import { claudeRuntimesKit } from '../../../../claude-code/daemon/lib/runtimes-kit/index.ts';
import { codexRuntimesKit } from '../../../../codex/daemon/lib/runtimes-kit/index.ts';
import { describe, it } from 'bun:test';
import should from 'should';
import {
  declaredModelIds,
  EMPTY_IMPORT_RECORD,
  freeName,
  instructionsCandidates,
  type HostDocumentRead,
  type HostHarnessScan,
  type ImportPlan,
  scannedMcpServers,
} from '../../../daemon/lib/account/import.ts';
import { mergeImport, mergeImportRecord, planImport } from '../../../daemon/lib/account/import-plan.ts';
import { looksSecret } from '@ferretry/std/credential-words';
import { parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import { profileScope } from '../../../daemon/lib/account/scope.ts';
import { TEST_STARTERS } from '../../support/starters.ts';

const IMPORT_KITS = new Map([
  ['claude', claudeRuntimesKit],
  ['codex', codexRuntimesKit],
] as const);

/** Placeholder secret values: shaped like real ones so detection fires, worthless as credentials. */
const FAKE_KEY = 'sk-placeholder-not-a-real-key-0000';
const FAKE_GH = 'ghp_placeholder000000000000000000';

const digest = (text: string): string => String(Bun.hash(text));

const text = (source: string, body: string): HostDocumentRead => ({
  kind: 'text',
  source,
  text: body,
  bytes: body.length,
});
const absent = (source: string): HostDocumentRead => ({ kind: 'absent', source });

const claude = (patch: Partial<HostHarnessScan> = {}): HostHarnessScan => ({
  harness: 'claude',
  command: '/bin/claude',
  login: { state: 'signed-in', email: 'person@example.test' },
  instructions: absent('/h/.claude/CLAUDE.md'),
  settings: absent('/h/.claude/settings.json'),
  mcp: absent('/h/.claude.json'),
  skills: [],
  missingCommands: [],
  problems: [],
  ...patch,
});

const codex = (patch: Partial<HostHarnessScan> = {}): HostHarnessScan => ({
  harness: 'codex',
  command: '/bin/codex',
  login: { state: 'signed-in' },
  instructions: absent('/h/.codex/AGENTS.md'),
  settings: absent('/h/.codex/config.toml'),
  hooks: absent('/h/.codex/hooks.json'),
  skills: [],
  missingCommands: [],
  problems: [],
  ...patch,
});

const component = (plan: ImportPlan, kind: string, name: string) =>
  plan.components.find(item => item.kind === kind && item.name === name)?.value;

const CLAUDE_SETTINGS = JSON.stringify({
  model: 'claude-opus-5',
  env: { ANTHROPIC_API_KEY: FAKE_KEY, LOG_LEVEL: 'debug', ANTHROPIC_SMALL_FAST_MODEL: 'claude-haiku-5' },
  permissions: { allow: ['Bash(ls)'] },
  hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'fmt' }] }] },
});

const CLAUDE_JSON = JSON.stringify({
  oauthAccount: { emailAddress: 'person@example.test' },
  mcpServers: {
    github: { type: 'stdio', command: 'npx', args: ['-y', 'server-github'], env: { GITHUB_TOKEN: FAKE_GH } },
    notes: { command: 'uvx', args: ['notes'] },
    docs: { type: 'http', url: 'https://mcp.example.test/mcp', headers: { Authorization: 'Bearer x' } },
  },
});

const CODEX_CONFIG = [
  'model = "gpt-5.6"',
  'cli_auth_credentials_store = "file"',
  'sqlite_home = "/somewhere"',
  '[shell_environment_policy]',
  'inherit = "all"',
  '[shell_environment_policy.set]',
  `OPENAI_API_KEY = "${FAKE_KEY}"`,
  '[mcp_servers.github]',
  'command = "npx"',
  'args = ["-y", "server-github"]',
  '[mcp_servers.github.env]',
  `GITHUB_TOKEN = "${FAKE_GH}"`,
  '[mcp_servers.linear]',
  'command = "npx"',
  'args = ["linear"]',
  'startup_timeout_sec = 10',
  '[mcp_servers.off]',
  'command = "x"',
  'enabled = false',
].join('\n');

const fullScans = (): HostHarnessScan[] => [
  claude({
    instructions: text('/h/.claude/CLAUDE.md', '# Be kind\n'),
    settings: text('/h/.claude/settings.json', CLAUDE_SETTINGS),
    mcp: text('/h/.claude.json', CLAUDE_JSON),
    skills: [
      { item: 'review', source: '/h/.claude/skills/review', digest: 'same' },
      { item: 'deploy', source: '/h/.claude/skills/deploy', digest: 'claude-deploy' },
      { item: 'solo', source: '/h/.claude/skills/solo', digest: 'solo' },
    ],
    missingCommands: ['uvx'],
  }),
  codex({
    instructions: text('/h/.codex/AGENTS.md', '# Be kind\r\n\n'),
    settings: text('/h/.codex/config.toml', CODEX_CONFIG),
    hooks: text('/h/.codex/hooks.json', JSON.stringify({ hooks: { Stop: [{ command: 'bell' }] } })),
    skills: [
      { item: 'review', source: '/h/.codex/skills/review', digest: 'same' },
      { item: 'deploy', source: '/h/.codex/skills/deploy', digest: 'codex-deploy' },
    ],
  }),
];

describe('planImport — a machine with both harnesses set up', () => {
  const plan = planImport(fullScans(), { kits: IMPORT_KITS, digest, starters: TEST_STARTERS });

  it('should share each login in place and never copy it (C1, C3)', () => {
    should(plan.credentials).deepEqual({
      'claude-you': { harness: 'claude', store: 'host' },
      'codex-you': { harness: 'codex', store: 'host' },
    });
  });

  it('should make one generic Instructions component when CLAUDE.md and AGENTS.md match (E9)', () => {
    should(component(plan, 'instructions', 'main')).deepEqual({ text: '# Be kind\n' });
    should(plan.preview.instructionsIdentical).be.true();
    should(plan.notes.map(note => note.text)).containEql('Instructions: same as your CLAUDE.md · one shared copy.');
  });

  it('should move every secret-looking value into the secret store and leave a reference (E7)', () => {
    should(component(plan, 'settings', 'claude-settings')).deepEqual({
      harness: 'claude',
      file: 'components/settings/claude-settings.json',
      env: {
        ANTHROPIC_API_KEY: '${secret:ANTHROPIC_API_KEY}',
        LOG_LEVEL: 'debug',
        ANTHROPIC_SMALL_FAST_MODEL: 'claude-haiku-5',
      },
    });
    should(component(plan, 'settings', 'codex-settings')).deepEqual({
      harness: 'codex',
      file: 'components/settings/codex-settings.toml',
      env: { OPENAI_API_KEY: '${secret:OPENAI_API_KEY}' },
    });
    should(plan.secrets.map(secret => secret.name).sort()).deepEqual([
      'ANTHROPIC_API_KEY',
      'GITHUB_TOKEN',
      'OPENAI_API_KEY',
    ]);
  });

  it('should keep the same value under one secret even when two harnesses hold it', () => {
    should(plan.secrets.filter(secret => secret.name === 'GITHUB_TOKEN')).have.length(1);
  });

  it('should never put a secret value anywhere but plan.secrets', () => {
    const { secrets: _secrets, ...rest } = plan;
    const visible = JSON.stringify(rest);
    should(visible.includes(FAKE_KEY)).be.false();
    should(visible.includes(FAKE_GH)).be.false();
    should(plan.preview.harnesses[0]?.secretKeys).deepEqual(['env.ANTHROPIC_API_KEY', 'mcp.github.env.GITHUB_TOKEN']);
  });

  it('should take hooks and MCP servers out of the settings files', () => {
    const claudeFile = plan.files.find(file => file.path === 'components/settings/claude-settings.json');
    should(claudeFile).deepEqual({
      kind: 'write',
      path: 'components/settings/claude-settings.json',
      content: `${JSON.stringify({ model: 'claude-opus-5', permissions: { allow: ['Bash(ls)'] } }, null, 2)}\n`,
    });
    const codexFile = plan.files.find(file => file.path === 'components/settings/codex-settings.toml');
    should(codexFile?.kind === 'write' && codexFile.content).match(/model = "gpt-5.6"/);
    should(
      codexFile?.kind === 'write' &&
        /mcp_servers|cli_auth_credentials_store|sqlite_home|OPENAI/.test(codexFile.content),
    ).be.false();
    should(codexFile?.kind === 'write' && codexFile.content).match(/inherit = "all"/);
    // Hooks are counted for the screen and never imported: no component, no file.
    should(component(plan, 'hooks', 'claude-hooks')).be.undefined();
    // Never silent: each tool's hooks are said with their count, before anything is imported.
    should(
      plan.notes.filter(note => note.text.startsWith('Not brought over: Hooks (1). ')).map(note => note.harness),
    ).deepEqual(['claude', 'codex']);
    should(component(plan, 'hooks', 'codex-hooks')).be.undefined();
    should(plan.files.some(file => file.path.startsWith('components/hooks/'))).be.false();
    should(plan.preview.harnesses[0]?.settings).deepEqual({ source: '/h/.claude/settings.json', count: 5, hooks: 1 });
  });

  it('should share an identical MCP server and keep a different one separately', () => {
    should(component(plan, 'mcp', 'github')).deepEqual({
      command: 'npx',
      args: ['-y', 'server-github'],
      env: { GITHUB_TOKEN: '${secret:GITHUB_TOKEN}' },
    });
    should(component(plan, 'mcp', 'linear')).deepEqual({ command: 'npx', args: ['linear'], harness: 'codex' });
    should(component(plan, 'mcp', 'notes')).deepEqual({ command: 'uvx', args: ['notes'], harness: 'claude' });
    should(component(plan, 'mcp', 'docs')).deepEqual({ url: 'https://mcp.example.test/mcp', harness: 'claude' });
    should(component(plan, 'mcp', 'off')).be.undefined();
  });

  it('should import an MCP server whose command is missing, with a warning (E8)', () => {
    should(plan.warnings['mcp/notes']).deepEqual([
      'Command not found: uvx. Install it on this machine; the server starts working once it is there.',
    ]);
    should(plan.warnings['mcp/docs']).deepEqual([
      'Not imported from your docs server: headers. Add it again yourself.',
    ]);
    should(plan.warnings['mcp/linear']).deepEqual([
      'Not imported from your linear server: startup_timeout_sec. Add it again yourself.',
    ]);
  });

  it('should share identical skills and keep a differing one per harness', () => {
    should(component(plan, 'skills', 'skills')).deepEqual({ items: ['review'] });
    should(component(plan, 'skills', 'claude-skills')).deepEqual({ items: ['deploy', 'solo'], harness: 'claude' });
    should(component(plan, 'skills', 'codex-skills')).deepEqual({ items: ['deploy-codex'], harness: 'codex' });
    should(plan.files).containEql({
      kind: 'copy-directory',
      path: 'skills/deploy-codex',
      from: '/h/.codex/skills/deploy',
    });
    should(plan.notes.map(note => note.text)).containEql(
      'Your Codex skill "deploy" differs from the Claude Code one, so it was kept separately as "deploy-codex".',
    );
  });

  it('should derive each model set from what the settings name', () => {
    should(component(plan, 'modelSets', 'claude-models')).deepEqual({
      models: ['claude-opus-5', 'claude-haiku-5'],
      default: 'claude-opus-5',
    });
    should(component(plan, 'modelSets', 'codex-models')).deepEqual({ models: ['gpt-5.6'], default: 'gpt-5.6' });
  });

  it('should build one profile per harness in the design order, never one mixing both (P7, O2)', () => {
    should(plan.profiles).deepEqual({
      'claude-default': {
        layers: [
          'profile/ferretry-claude',
          'instructions/main',
          'mcp/github',
          'mcp/notes',
          'mcp/docs',
          'skills/skills',
          'skills/claude-skills',
          'settings/claude-settings',
          'modelSets/claude-models',
        ],
      },
      'codex-default': {
        layers: [
          'profile/ferretry-codex',
          'instructions/main',
          'mcp/github',
          'mcp/linear',
          'skills/skills',
          'skills/codex-skills',
          'settings/codex-settings',
          'modelSets/codex-models',
        ],
      },
    });
    should(plan.runtimes).deepEqual({
      'claude-default': { credential: 'claude-you', profile: 'claude-default' },
      'codex-default': { credential: 'codex-you', profile: 'codex-default' },
    });
  });

  it('should leave every profile it makes Claude only or Codex only', () => {
    const model = mergeImport(undefined, plan);
    should(profileScope(model, 'claude-default')).deepEqual({ kind: 'scoped', scope: 'claude' });
    should(profileScope(model, 'codex-default')).deepEqual({ kind: 'scoped', scope: 'codex' });
  });

  it('should merge into a document the schema accepts', () => {
    const model = mergeImport(undefined, plan);
    should(Object.keys(model.runtimes)).deepEqual(['claude-default', 'codex-default']);
    should(model.components.mcp.github?.env).deepEqual({ GITHUB_TOKEN: '${secret:GITHUB_TOKEN}' });
  });

  it('should record what it made so Import again can tell what changed', () => {
    should(plan.record.profiles).deepEqual({ claude: 'claude-default', codex: 'codex-default' });
    should(plan.record.components['instructions/main']?.sources).deepEqual([
      '/h/.claude/CLAUDE.md',
      '/h/.codex/AGENTS.md',
    ]);
  });
});

describe('planImport — instructions and harness choices', () => {
  it('should keep different CLAUDE.md and AGENTS.md as two harness-only components (E9)', () => {
    // Act
    const plan = planImport(
      [claude({ instructions: text('/c', 'claude words') }), codex({ instructions: text('/x', 'codex words') })],
      { kits: IMPORT_KITS, digest, starters: TEST_STARTERS },
    );

    // Assert
    should(component(plan, 'instructions', 'claude-instructions')).deepEqual({
      text: 'claude words',
      harness: 'claude',
    });
    should(component(plan, 'instructions', 'codex-instructions')).deepEqual({
      text: 'codex words',
      harness: 'codex',
    });
    should(plan.preview.instructionsIdentical).be.false();
    should(plan.notes.map(note => note.text)).containEql(
      'Instructions: different from your CLAUDE.md · kept separately.',
    );
  });

  it('should narrow the one instructions document found when both harnesses are imported', () => {
    const plan = planImport([claude({ instructions: text('/c', 'claude words') }), codex()], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
    });
    should(component(plan, 'instructions', 'claude-instructions')).deepEqual({
      text: 'claude words',
      harness: 'claude',
    });
    should(plan.preview.instructionsIdentical).be.undefined();
  });

  it('should import only Claude when Codex is not installed, and say so quietly (E3)', () => {
    // Arrange
    const { command: _command, ...uninstalled } = codex({ instructions: text('/x', 'codex words') });

    // Act
    const plan = planImport(
      [
        claude({ instructions: text('/c', 'claude words'), skills: [{ item: 'a', source: '/a', digest: 'a' }] }),
        uninstalled,
      ],
      { kits: IMPORT_KITS, digest, starters: TEST_STARTERS },
    );

    // Assert — a lone harness's things are its own, named and scoped to it.
    should(plan.imported).deepEqual(['claude']);
    should(component(plan, 'instructions', 'claude-instructions')).deepEqual({
      text: 'claude words',
      harness: 'claude',
    });
    should(component(plan, 'skills', 'claude-skills')).deepEqual({ items: ['a'], harness: 'claude' });
    should(Object.keys(plan.runtimes)).deepEqual(['claude-default']);
    should(plan.notes).containEql({ harness: 'codex', text: "Codex isn't installed · Install later in Settings." });
    should(plan.preview.harnesses[1]).deepEqual({
      harness: 'codex',
      installed: false,
      account: { state: 'signed-in' },
      missingCommands: [],
      mcpServers: [],
      skills: [],
      codexProfiles: [],
      projectInstructions: [],
      secretKeys: [],
      problems: [],
    });
  });

  it('should import only the harnesses the person chose', () => {
    const plan = planImport(fullScans(), { kits: IMPORT_KITS, digest, starters: TEST_STARTERS, include: ['codex'] });
    should(plan.imported).deepEqual(['codex']);
    should(Object.keys(plan.credentials)).deepEqual(['codex-you']);
  });

  it('should import nothing when nothing is chosen (E10)', () => {
    const plan = planImport(fullScans(), { kits: IMPORT_KITS, digest, starters: TEST_STARTERS, include: [] });
    should(plan.components).be.empty();
    should(plan.profiles).deepEqual({});
    should(plan.runtimes).deepEqual({});
  });
});

describe('planImport — logins (E4, E6, G5)', () => {
  const noteFor = (login: HostHarnessScan['login']) =>
    planImport([claude({ login })], { kits: IMPORT_KITS, digest, starters: TEST_STARTERS }).notes.find(
      note => note.harness === 'claude',
    )?.text;

  it('should say the login is shared with the terminal when signed in', () => {
    should(noteFor({ state: 'signed-in', email: 'a@b.test' })).equal(
      'Login · your login. Ferretry and your own `claude` share this login: signing out in one signs out both.',
    );
    should(noteFor({ state: 'signed-in' })).match(/^Login · your login\./);
  });

  it('should import anyway when a refresh is due (E6)', () => {
    should(noteFor({ state: 'refresh-due' })).equal(
      'Login · your login · Refresh due. Ferretry renews it the first time you launch.',
    );
  });

  it('should import the setup and leave sign-in for later when not signed in (E4)', () => {
    // Act
    const plan = planImport([claude({ login: { state: 'not-signed-in' } })], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
    });

    // Assert
    should(plan.credentials).deepEqual({ 'claude-you': { harness: 'claude', store: 'host' } });
    should(plan.notes[0]?.text).match(/isn't signed in on this machine\. Your setup was still imported/);
  });

  it('should keep an unreadable login as a pointer and say why', () => {
    should(noteFor({ state: 'unreadable', reason: 'keychain locked' })).match(/\(keychain locked\)/);
    should(noteFor({ state: 'unreadable' })).match(/\(no reason given\)/);
  });

  it('should make an empty slot when the login cannot be shared in place (G5)', () => {
    // Act
    const plan = planImport([codex({ login: { state: 'not-shareable', reason: 'keyring' } })], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
    });

    // Assert
    should(plan.credentials).deepEqual({ 'codex-you': { harness: 'codex', store: 'ferretry' } });
    should(plan.notes[0]?.text).equal(
      "Your Codex login can't be shared in place (keyring), so this login needs its own sign-in.",
    );
    should(
      planImport([codex({ login: { state: 'not-shareable' } })], { kits: IMPORT_KITS, digest, starters: TEST_STARTERS })
        .notes[0]?.text,
    ).match(/\(it is not kept in a file\)/);
  });
});

describe('planImport — nothing found (E5)', () => {
  it('should make a plain Starter profile: the built-in profile of the harness under a model set', () => {
    // Act
    const plan = planImport([claude(), codex()], { kits: IMPORT_KITS, digest, starters: TEST_STARTERS });

    // Assert
    should(plan.profiles).deepEqual({
      'claude-starter': { layers: ['profile/ferretry-claude', 'modelSets/claude-models'] },
      'codex-starter': { layers: ['profile/ferretry-codex', 'modelSets/codex-models'] },
    });
    should(component(plan, 'modelSets', 'claude-models')).deepEqual({
      models: [TEST_STARTERS.claude],
      default: TEST_STARTERS.claude,
    });
    should(Object.keys(plan.runtimes)).deepEqual(['claude-starter', 'codex-starter']);
    should(plan.notes.map(note => note.text)).containEql(
      "Nothing found. A plain Starter profile: Ferretry's autonomous defaults and a model set. You can add to it later.",
    );
  });

  it('should treat an empty instructions file or settings document as nothing', () => {
    const plan = planImport([claude({ instructions: text('/c', '  \n'), settings: text('/s', '   ') })], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
    });
    should(Object.keys(plan.profiles)).deepEqual(['claude-starter']);
  });
});

describe('planImport — documents it could not use', () => {
  it('should report each unreadable, oversized or invalid document and import the rest', () => {
    // Act
    const plan = planImport(
      [
        claude({
          instructions: { kind: 'too-large', source: '/c', bytes: 9 },
          settings: text('/s', '{not json'),
          mcp: { kind: 'unreadable', source: '/m', reason: 'denied' },
          problems: ['scan problem'],
        }),
        codex({ settings: text('/t', 'x = = 1'), hooks: { kind: 'unreadable', source: '/hk', reason: 'denied' } }),
      ],
      { kits: IMPORT_KITS, digest, starters: TEST_STARTERS },
    );

    // Assert
    const [claudePreview, codexPreview] = plan.preview.harnesses;
    should(claudePreview?.problems).deepEqual([
      'scan problem',
      'CLAUDE.md at /c is 9 bytes, too large to import',
      'settings.json at /s is not valid json, so it was not imported',
    ]);
    should(codexPreview?.problems).containEql(
      'config.toml at /t is not valid toml (line 1, column 5), so it was not imported',
    );
    should(codexPreview?.problems).containEql('hooks.json at /hk could not be read (denied)');
  });

  it('should say where a broken settings file stops and never repeat what the parser quoted from it', () => {
    // Arrange: a credential-looking value on the broken line; both parsers quote the line in their own messages.
    const KEY = 'sk-ant-api03-LEAKCANARY0123456789';
    const brokenToml = `model = "gpt-6.2"\napi_key = ${KEY}\n`;
    const brokenJson = `{"env": {"ANTHROPIC_API_KEY": "${KEY}"\n  "other": 1}}`;

    // Act
    const plan = planImport(
      [claude({ settings: text('/s', brokenJson) }), codex({ settings: text('/t', brokenToml) })],
      { kits: IMPORT_KITS, digest, starters: TEST_STARTERS },
    );

    // Assert
    const [claudePreview, codexPreview] = plan.preview.harnesses;
    should(codexPreview?.problems).containEql(
      'config.toml at /t is not valid toml (line 2, column 11), so it was not imported',
    );
    const claudeProblem = claudePreview?.problems.find(problem => problem.startsWith('settings.json at /s')) ?? '';
    should(claudeProblem).equal('settings.json at /s is not valid json, so it was not imported');
    const everything = JSON.stringify(plan);
    should(everything).not.containEql('LEAKCANARY');
    should(everything).not.containEql('api_key');
  });

  it('should leave out environment entries a component cannot carry, saying which', () => {
    // Act
    const plan = planImport(
      [
        claude({
          settings: text(
            '/s',
            JSON.stringify({
              env: {
                CLAUDE_CONFIG_DIR: '/elsewhere',
                'bad-name': 'x',
                NESTED: { a: 1 },
                BROKEN: '${secret:lower}',
                COUNT: 3,
                REF: '$HOME_TOKEN',
                SHORT_TOKEN: 'abc',
              },
            }),
          ),
        }),
      ],
      { kits: IMPORT_KITS, digest, starters: TEST_STARTERS },
    );

    // Assert
    should(component(plan, 'settings', 'claude-settings')).deepEqual({
      harness: 'claude',
      env: { COUNT: '3', REF: '$HOME_TOKEN', SHORT_TOKEN: 'abc' },
    });
    should(plan.preview.harnesses[0]?.problems).deepEqual([
      'Left out of your settings.json: env.CLAUDE_CONFIG_DIR (Ferretry sets it for each runtime), env.bad-name (not an environment variable name), env.NESTED (not a text value), env.BROKEN (a malformed secret reference).',
    ]);
  });

  it('should skip MCP servers that cannot be imported and skills with unusable names', () => {
    // Act
    const plan = planImport(
      [
        claude({
          mcp: text(
            '/m',
            JSON.stringify({
              mcpServers: {
                nothing: { type: 'stdio' },
                badurl: { url: 'not a url' },
                scalar: 3,
                withenv: { command: 'run', env: { 'bad-name': 'x' } },
              },
            }),
          ),
          skills: [{ item: '..', source: '/x', digest: 'x' }],
        }),
      ],
      { kits: IMPORT_KITS, digest, starters: TEST_STARTERS },
    );

    // Assert
    should(plan.preview.harnesses[0]?.mcpServers).deepEqual(['withenv']);
    should(component(plan, 'mcp', 'withenv')).deepEqual({ command: 'run', harness: 'claude' });
    should(plan.warnings['mcp/withenv']).deepEqual([
      'Left out: withenv.env.bad-name (not an environment variable name).',
    ]);
    should(plan.preview.harnesses[0]?.problems).deepEqual([
      'MCP server "nothing" names neither a command nor a url, so it was not imported.',
      'MCP server "badurl" has a url that is not a web address, so it was not imported.',
      'Skill ".." has a folder name Ferretry cannot use, so it was not imported.',
    ]);
  });

  it('should read Codex hooks written without the hooks wrapper', () => {
    const plan = planImport([codex({ hooks: text('/hk', JSON.stringify({ Stop: [{ hooks: [1, 2] }] })) })], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
    });
    should(plan.preview.harnesses[0]?.settings).deepEqual({ source: '/hk', count: 0, hooks: 2 });
  });

  it('should drop an empty shell environment policy once its set moves out', () => {
    const plan = planImport([codex({ settings: text('/t', `[shell_environment_policy.set]\nLOG = "1"\n`) })], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
    });
    should(component(plan, 'settings', 'codex-settings')).deepEqual({ harness: 'codex', env: { LOG: '1' } });
  });
});

describe('planImport — Import again (O6)', () => {
  const first = planImport(fullScans(), { kits: IMPORT_KITS, digest, starters: TEST_STARTERS });
  const existing = mergeImport(undefined, first);

  it('should add nothing and report the runtimes that already exist (E15)', () => {
    // Act
    const again = planImport(fullScans(), {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      existing,
      record: first.record,
    });

    // Assert
    should(again.components).be.empty();
    should(again.credentials).deepEqual({});
    should(again.updates).be.empty();
    should(again.profiles).deepEqual({});
    should(again.runtimes).deepEqual({});
    should(again.duplicates).deepEqual([
      { harness: 'claude', existing: 'claude-default', suggested: 'claude-default-2' },
      { harness: 'codex', existing: 'codex-default', suggested: 'codex-default-2' },
    ]);
  });

  it('should add a duplicate runtime when asked to anyway', () => {
    const again = planImport(fullScans(), {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      existing,
      record: first.record,
      addDuplicates: ['claude'],
    });
    should(again.runtimes).deepEqual({
      'claude-default-2': { credential: 'claude-you', profile: 'claude-default' },
    });
  });

  it('should offer, never apply, an update to a component whose source changed', () => {
    // Arrange
    const scans = fullScans();
    scans[0] = { ...(scans[0] as HostHarnessScan), instructions: text('/h/.claude/CLAUDE.md', '# Be kinder\n') };
    scans[1] = { ...(scans[1] as HostHarnessScan), instructions: text('/h/.codex/AGENTS.md', '# Be kinder\n') };

    // Act
    const again = planImport(scans, {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      existing,
      record: first.record,
    });

    // Assert
    should(again.components).be.empty();
    should(again.updates.map(update => update.reference)).deepEqual(['instructions/main']);
    should(mergeImport(existing, again).components.instructions.main).deepEqual(existing.components.instructions.main);
    const accepted = mergeImportRecord(again, ['instructions/main']);
    should(accepted.components['instructions/main']?.digest).equal(again.updates[0]?.digest);
    should(mergeImportRecord(again).components['instructions/main']?.digest).equal(
      first.record.components['instructions/main']?.digest,
    );
  });

  it('should carry the secrets an offered update needs', () => {
    // Arrange
    const scans = fullScans();
    const changed = JSON.stringify({ ...JSON.parse(CLAUDE_SETTINGS), theme: 'dark' });
    scans[0] = { ...(scans[0] as HostHarnessScan), settings: text('/h/.claude/settings.json', changed) };

    // Act
    const again = planImport(scans, {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      existing,
      record: first.record,
      existingSecrets: ['ANTHROPIC_API_KEY'],
    });
    const update = again.updates.find(entry => entry.reference === 'settings/claude-settings');

    // Assert — the store already has the old name, so the value goes under a fresh one.
    should(update?.secrets.map(secret => secret.name)).deepEqual(['ANTHROPIC_API_KEY_2']);
    should(again.secrets).be.empty();
    const merged = mergeImport(existing, again, ['settings/claude-settings']);
    should(merged.components.settings['claude-settings']?.env?.ANTHROPIC_API_KEY).equal(
      '${secret:ANTHROPIC_API_KEY_2}',
    );
  });

  it('should add what is new and extend the profile the first import made', () => {
    // Arrange
    const scans = fullScans();
    scans[0] = {
      ...(scans[0] as HostHarnessScan),
      skills: [...(scans[0] as HostHarnessScan).skills, { item: 'fresh', source: '/f', digest: 'f' }],
    };

    // Act
    const again = planImport(scans, {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      existing,
      record: first.record,
    });

    // Assert — the claude-skills component changed (an update) and nothing was silently replaced.
    should(again.updates.map(update => update.reference)).deepEqual(['skills/claude-skills']);
    should(again.profiles).deepEqual({});
  });

  it('should keep the compactAt of the profile it extends', () => {
    // Arrange
    const earlier = planImport([claude({ instructions: text('/c', 'mine') })], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
    });
    const merged = mergeImport(undefined, earlier);
    const profileName = 'claude-default';
    const tuned = parseAccountModel({
      ...merged,
      profiles: { ...merged.profiles, [profileName]: { ...merged.profiles[profileName], compactAt: 250_000 } },
    });
    const scans = [
      claude({
        instructions: text('/c', 'mine'),
        skills: [{ item: 'fresh', source: '/f', digest: 'f' }],
      }),
    ];

    // Act
    const again = planImport(scans, {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      existing: tuned,
      record: earlier.record,
    });

    // Assert
    should(again.profiles[profileName]?.layers.length).be.above(merged.profiles[profileName]?.layers.length as number);
    should(again.profiles[profileName]?.compactAt).equal(250_000);
  });

  it('should take the next free name beside a component the person made themselves', () => {
    // Arrange — the person's own "claude-instructions" and "claude-settings", and a profile called default.
    const own = mergeImport(
      undefined,
      planImport([claude({ instructions: text('/o', 'mine') })], {
        kits: IMPORT_KITS,
        digest,
        starters: TEST_STARTERS,
      }),
    );
    const scans = [
      claude({
        instructions: text('/c', 'theirs'),
        settings: text('/s', JSON.stringify({ theme: 'dark' })),
      }),
    ];
    const personal = mergeImport(
      own,
      planImport([claude({ settings: text('/p', JSON.stringify({ a: 1 })) })], {
        kits: IMPORT_KITS,
        digest,
        starters: TEST_STARTERS,
        existing: own,
        record: EMPTY_IMPORT_RECORD,
      }),
    );

    // Act
    const plan = planImport(scans, { kits: IMPORT_KITS, digest, starters: TEST_STARTERS, existing: personal });

    // Assert
    should(component(plan, 'instructions', 'claude-instructions-2')).deepEqual({ text: 'theirs', harness: 'claude' });
    should(plan.files.map(file => file.path)).not.containEql('components/instructions/claude-instructions-2.md');
    should(component(plan, 'settings', 'claude-settings-2')).deepEqual({
      harness: 'claude',
      file: 'components/settings/claude-settings-2.json',
    });
    should(Object.keys(plan.profiles)).deepEqual(['claude-default-3']);
    should(plan.credentials).deepEqual({});
    should(Object.keys(plan.runtimes)).deepEqual(['claude-default-3']);
  });

  it('should give a credential a free id when the usual one is taken by another login', () => {
    // Arrange
    const existingModel = mergeImport(
      undefined,
      planImport([codex({ login: { state: 'not-shareable' } })], {
        kits: IMPORT_KITS,
        digest,
        starters: TEST_STARTERS,
      }),
    );

    // Act
    const plan = planImport([codex({ login: { state: 'not-shareable' } })], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      existing: existingModel,
    });

    // Assert
    should(plan.credentials).deepEqual({ 'codex-you-2': { harness: 'codex', store: 'ferretry' } });
  });

  it('should extend an import-made profile with what is new', () => {
    // Arrange
    const base = planImport([claude({ instructions: text('/c', 'x') })], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
    });
    const model = mergeImport(undefined, base);

    // Act
    const again = planImport(
      [claude({ instructions: text('/c', 'x'), skills: [{ item: 'n', source: '/n', digest: 'n' }] })],
      { kits: IMPORT_KITS, digest, starters: TEST_STARTERS, existing: model, record: base.record },
    );

    // Assert
    should(again.profiles).deepEqual({
      'claude-default': {
        layers: [
          'profile/ferretry-claude',
          'instructions/claude-instructions',
          'modelSets/claude-models',
          'skills/claude-skills',
        ],
      },
    });
  });
});

describe('the import preview', () => {
  it('should be the plan preview, with names and no values', () => {
    const { preview } = planImport(fullScans(), { kits: IMPORT_KITS, digest: text => text });
    should(JSON.stringify(preview).includes(FAKE_KEY)).be.false();
    should(preview.harnesses.map(harness => harness.mcpServers)).deepEqual([
      ['github', 'notes', 'docs'],
      ['github', 'linear'],
    ]);
    should(preview.harnesses[0]?.instructions).deepEqual({
      name: 'CLAUDE.md',
      source: '/h/.claude/CLAUDE.md',
      bytes: 10,
    });
  });
});

describe('looksSecret', () => {
  it('should flag credential-shaped names and token-shaped values', () => {
    should(looksSecret('GITHUB_TOKEN', 'abcdefghij')).be.true();
    should(looksSecret('OPENAI_API_KEY', 'abcdefghij')).be.true();
    should(looksSecret('apiKey', 'abcdefghij')).be.true();
    should(looksSecret('APIKEY', 'abcdefghij')).be.true();
    should(looksSecret('ANYTHING', FAKE_GH)).be.true();
  });

  it('should leave flags, references and ordinary values alone', () => {
    should(looksSecret('AUTH', '1')).be.false();
    should(looksSecret('GITHUB_TOKEN', '$GITHUB_TOKEN')).be.false();
    should(looksSecret('GITHUB_TOKEN', '${GITHUB_TOKEN}')).be.false();
    should(looksSecret('GITHUB_TOKEN', 'Bearer ${secret:GITHUB}')).be.false();
    should(looksSecret('LOG_LEVEL', 'debugging')).be.false();
  });
});

describe('freeName', () => {
  it('should return the name when free, else the first free -N', () => {
    should(freeName('a', () => false)).equal('a');
    should(freeName('a', name => name === 'a' || name === 'a-2')).equal('a-3');
  });
});

describe('declaredModelIds', () => {
  it('should read the model, env names ending in MODEL and profile models, once each', () => {
    should(
      declaredModelIds({
        model: ' gpt-5 ',
        env: { SMALL_MODEL: 'gpt-4', OTHER: 'x', MODEL: 'gpt-5' },
        profiles: { a: { model: 'o3' }, b: 'scalar', c: { model: '' } },
      }),
    ).deepEqual(['gpt-5', 'gpt-4', 'o3']);
    should(declaredModelIds({ model: 3 })).deepEqual([]);
  });
});

describe('scannedMcpServers', () => {
  it('should read no servers from a Claude scan with no .claude.json', () => {
    const { mcp: _mcp, ...withoutMcp } = claude();
    should(scannedMcpServers(withoutMcp, claudeRuntimesKit)).deepEqual([]);
  });

  it('should drop the env of a url server and the args of an empty list', () => {
    should(
      scannedMcpServers(
        claude({
          mcp: text(
            '/m',
            JSON.stringify({
              mcpServers: { a: { url: 'https://x.test', env: { A: 'b' } }, b: { command: 'c', args: [] } },
            }),
          ),
        }),
        claudeRuntimesKit,
      ),
    ).deepEqual([
      { name: 'a', url: 'https://x.test', ignored: [] },
      { name: 'b', command: 'c', ignored: [] },
    ]);
  });
});

describe('secret names', () => {
  it('should give a name that does not start with a letter a prefix, and two values two names', () => {
    // Act
    const plan = planImport(
      [
        claude({
          settings: text('/s', JSON.stringify({ env: { _TOKEN: FAKE_KEY } })),
          mcp: text('/m', JSON.stringify({ mcpServers: { a: { command: 'a', env: { _TOKEN: FAKE_GH } } } })),
        }),
      ],
      { kits: IMPORT_KITS, digest, starters: TEST_STARTERS },
    );

    // Assert
    should(plan.secrets.map(secret => [secret.name, secret.from])).deepEqual([
      ['S__TOKEN', 'settings.json · env._TOKEN'],
      ['S__TOKEN_2', 'claude MCP server a · a.env._TOKEN'],
    ]);
  });
});

describe('planImport — one profile per harness (P7)', () => {
  it('should make a profile for a harness imported for the first time from what an earlier import made', () => {
    // Arrange — Claude alone first: its instructions are Claude's own, so Codex's profile is not handed them.
    const first = planImport([claude({ instructions: text('/c', 'shared words') })], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
    });
    const existing = mergeImport(undefined, first);

    // Act
    const again = planImport(
      [claude({ instructions: text('/c', 'shared words') }), codex({ instructions: text('/x', 'codex words') })],
      { kits: IMPORT_KITS, digest, starters: TEST_STARTERS, existing, record: first.record, include: ['codex'] },
    );

    // Assert — Codex gets its own instructions and model set, never Claude's instructions.
    should(again.profiles).deepEqual({
      'codex-default': {
        layers: ['profile/ferretry-codex', 'instructions/codex-instructions', 'modelSets/codex-models'],
      },
    });
    should(again.runtimes).deepEqual({
      'codex-default': { credential: 'codex-you', profile: 'codex-default' },
    });
    should(again.record.profiles).deepEqual({ claude: 'claude-default', codex: 'codex-default' });
  });

  it('should make a Starter for a harness with nothing found, beside a model set the person made', () => {
    // Arrange — a Starter for Claude, whose model set is all a record holds.
    const first = planImport([claude()], { kits: IMPORT_KITS, digest, starters: TEST_STARTERS });
    const existing = mergeImport(undefined, first);

    // Act — Codex arrives with nothing found, and the person already has a set under the name it wants.
    const own = {
      ...existing,
      components: {
        ...existing.components,
        modelSets: { ...existing.components.modelSets, 'codex-models': { models: ['gpt-6'], default: 'gpt-6' } },
      },
    };
    const again = planImport([claude(), codex()], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      existing: own,
      record: first.record,
      include: ['codex'],
    });

    // Assert
    should(again.profiles).deepEqual({
      'codex-starter': { layers: ['profile/ferretry-codex', 'modelSets/codex-models-2'] },
    });
  });
});

describe('planImport — one tool imported after the other (r9 A1/A3)', () => {
  const claudeScan = (body = 'claude words') =>
    claude({ instructions: text('/c', body), skills: [{ item: 'x', source: '/x', digest: 'x' }] });
  const codexScan = () =>
    codex({ instructions: text('/a', 'codex words'), skills: [{ item: 'y', source: '/y', digest: 'y' }] });

  it('should add the second tool its own instructions and skills, and leave the first tool its own', () => {
    // Arrange — Claude applied alone: instructions A + skill x.
    const first = planImport([claudeScan(), codex()], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      include: ['claude'],
    });
    const afterClaude = mergeImport(undefined, first);

    // Act — then a rescan, and Codex alone: instructions B + skill y.
    const second = planImport([claudeScan(), codexScan()], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      existing: afterClaude,
      record: mergeImportRecord(first),
      include: ['codex'],
    });
    const afterCodex = mergeImport(afterClaude, second);

    // Assert — new items, not updates of Claude's.
    should(second.updates).deepEqual([]);
    should(component(second, 'instructions', 'codex-instructions')).deepEqual({
      text: 'codex words',
      harness: 'codex',
    });
    should(component(second, 'skills', 'codex-skills')).deepEqual({ items: ['y'], harness: 'codex' });
    should(afterCodex.components.instructions['claude-instructions']).deepEqual({
      text: 'claude words',
      harness: 'claude',
    });
    should(afterCodex.profiles['claude-default']?.layers).containEql('instructions/claude-instructions');
    should(afterCodex.profiles['claude-default']?.layers).containEql('skills/claude-skills');
    should(afterCodex.profiles['codex-default']?.layers).deepEqual([
      'profile/ferretry-codex',
      'instructions/codex-instructions',
      'skills/codex-skills',
      'modelSets/codex-models',
    ]);
    should(second.files.map(file => file.path)).containEql('skills/y');
    should(first.files.map(file => file.path)).containEql('skills/x');
  });

  const claudeWithGithub = (args: string[]) =>
    claude({ mcp: text('/m', JSON.stringify({ mcpServers: { github: { command: 'gh-mcp', args } } })) });
  const codexWithGithub = (args: string[]) =>
    codex({
      settings: text(
        '/t',
        `[mcp_servers.github]\ncommand = "gh-mcp"\nargs = [${args.map(arg => `"${arg}"`).join(', ')}]\n`,
      ),
    });
  /** Claude applied alone, then Codex imported on its own with the same-named server `codexArgs` describes. */
  const claudeThenCodex = (codexArgs: string[]) => {
    const first = planImport([claudeWithGithub(['a']), codex()], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      include: ['claude'],
    });
    const afterClaude = mergeImport(undefined, first);
    const second = planImport([claudeWithGithub(['a']), codexWithGithub(codexArgs)], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      existing: afterClaude,
      record: mergeImportRecord(first),
      include: ['codex'],
    });
    return { afterClaude, second, afterCodex: mergeImport(afterClaude, second), record: mergeImportRecord(second) };
  };

  it('should give the second tool its OWN copy of an identical same-named MCP server, and leave the first alone', () => {
    // Act
    const { afterClaude, second, afterCodex } = claudeThenCodex(['a']);

    // Assert — nothing of Claude's is widened or updated; Codex's is a new scoped item in Codex's profile only.
    should(second.updates).deepEqual([]);
    should(second.components.map(item => item.name)).containEql('codex-github');
    should(afterClaude.components.mcp.github).deepEqual({ command: 'gh-mcp', args: ['a'], harness: 'claude' });
    should(afterCodex.components.mcp.github).deepEqual({ command: 'gh-mcp', args: ['a'], harness: 'claude' });
    should(afterCodex.components.mcp['codex-github']).deepEqual({ command: 'gh-mcp', args: ['a'], harness: 'codex' });
    should(afterCodex.profiles['codex-default']?.layers).containEql('mcp/codex-github');
    should(afterCodex.profiles['codex-default']?.layers).not.containEql('mcp/github');
    should(afterCodex.profiles['claude-default']?.layers).containEql('mcp/github');
    should(afterCodex.profiles['claude-default']?.layers).not.containEql('mcp/codex-github');
  });

  it('should keep a different same-named MCP server under its own tool name and add it to that tool profile', () => {
    // Act
    const { afterCodex, second, record } = claudeThenCodex(['b']);

    // Assert — Claude's server is untouched; Codex's is its own item.
    should(second.updates).deepEqual([]);
    should(afterCodex.components.mcp.github).deepEqual({ command: 'gh-mcp', args: ['a'], harness: 'claude' });
    should(afterCodex.components.mcp['codex-github']).deepEqual({ command: 'gh-mcp', args: ['b'], harness: 'codex' });
    should(afterCodex.profiles['codex-default']?.layers).containEql('mcp/codex-github');
    should(afterCodex.profiles['codex-default']?.layers).not.containEql('mcp/github');
    should(afterCodex.profiles['claude-default']?.layers).not.containEql('mcp/codex-github');

    // And importing Codex again with the server unchanged offers nothing.
    const again = planImport([claudeWithGithub(['a']), codexWithGithub(['b'])], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      existing: afterCodex,
      record,
      include: ['codex'],
    });
    should(again.updates).deepEqual([]);
    should(again.components).deepEqual([]);
  });

  it("should map a tool's re-import to its OWN items: update the changed instructions, nothing for the unchanged server, no -2 copies", () => {
    // Arrange — Claude (instructions, skill, github) then Codex (its own, the same github).
    const claudeWith = (body: string) =>
      claude({
        instructions: text('/c', body),
        skills: [{ item: 'x', source: '/x', digest: 'x' }],
        mcp: text('/m', JSON.stringify({ mcpServers: { github: { command: 'gh-mcp', args: ['a'] } } })),
      });
    const first = planImport([claudeWith('claude words'), codex()], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      include: ['claude'],
    });
    const afterClaude = mergeImport(undefined, first);
    const second = planImport([claudeWith('claude words'), codexWithGithub(['a'])], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      existing: afterClaude,
      record: mergeImportRecord(first),
      include: ['codex'],
    });
    const afterCodex = mergeImport(afterClaude, second);
    const record = mergeImportRecord(second);
    const claudeAgain = claudeWith('claude words, edited');

    // Act
    const again = planImport([claudeAgain, codexWithGithub(['a'])], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      existing: afterCodex,
      record,
      include: ['claude'],
    });

    // Assert
    should(again.updates.map(update => update.reference)).deepEqual(['instructions/claude-instructions']);
    should(again.components).deepEqual([]);
    should(again.profiles).deepEqual({});

    // And Codex again, unchanged, offers nothing and creates no copy either.
    const codexAgain = planImport([claudeAgain, codexWithGithub(['a'])], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      existing: afterCodex,
      record,
      include: ['codex'],
    });
    should(codexAgain.updates).deepEqual([]);
    should(codexAgain.components).deepEqual([]);
  });

  it('should keep a server shared by both tools shared when its update is offered', () => {
    // Arrange — one pass imports both tools with the identical github server: one shared item.
    const both = (claudeArgs: string[]) => [claudeWithGithub(claudeArgs), codexWithGithub(['a'])];
    const first = planImport(both(['a']), { kits: IMPORT_KITS, digest, starters: TEST_STARTERS });
    const shared = mergeImport(undefined, first);

    // Act — Claude's copy of the server changes; the next import offers its update.
    const again = planImport(both(['b']), {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      existing: shared,
      record: mergeImportRecord(first),
    });

    // Assert — the update keeps the item's scope (shared: no harness), rather than narrowing it to Claude.
    const update = again.updates.find(each => each.reference === 'mcp/github');
    should(shared.components.mcp.github).deepEqual({ command: 'gh-mcp', args: ['a'] });
    should(update?.component.value).deepEqual({ command: 'gh-mcp', args: ['b'] });
  });

  it('should update the first tool its own item when it is imported again with changed text', () => {
    // Arrange — both applied in turn.
    const first = planImport([claudeScan(), codexScan()], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      include: ['claude'],
    });
    const afterClaude = mergeImport(undefined, first);
    const second = planImport([claudeScan(), codexScan()], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      existing: afterClaude,
      record: mergeImportRecord(first),
      include: ['codex'],
    });
    const afterCodex = mergeImport(afterClaude, second);

    // Act — Claude's CLAUDE.md changed.
    const again = planImport([claudeScan('claude words, edited'), codexScan()], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
      existing: afterCodex,
      record: mergeImportRecord(second),
      include: ['claude'],
    });

    // Assert — only Claude's own instructions are offered as an update.
    should(again.updates.map(update => update.reference)).deepEqual(['instructions/claude-instructions']);
    should(again.updates[0]?.component.value).deepEqual({ text: 'claude words, edited', harness: 'claude' });
  });
});

describe('the digest an instructions candidate is recorded under', () => {
  it('should be the one form: the scope and the text, with no pointer to a file', () => {
    // Arrange
    const claude = { harness: 'claude' as const, instructions: { text: 'claude words', source: '/h/CLAUDE.md' } };

    // Act
    const [only] = instructionsCandidates([{ ...claude, codexProfiles: [], mcp: [], skills: [] } as never]).candidates;

    // Assert — it reads as its own text and scope, so the same source twice is the same digest.
    should(only?.digestText).equal('{"harness":"claude"}\nclaude words');
  });
});

describe('instructions with one line a write rule refuses', () => {
  const KEY = ['Zk3pQ9', 'vLm2Xa', '7TrB4w'].join('');
  const rules = (...lines: string[]): string => lines.join('\n');

  it('should leave the whole text out with one sentence and import everything else', () => {
    // Arrange — Claude's rules hold one such line; Codex's are ordinary.
    const bad = rules('# Rules', 'be kind', `OPENAI_KEY=${KEY}`, 'be brief');
    const plan = planImport(
      [
        claude({ instructions: text('/h/.claude/CLAUDE.md', bad) }),
        codex({ instructions: text('/h/.codex/AGENTS.md', 'codex words') }),
      ],
      { kits: IMPORT_KITS, digest, starters: TEST_STARTERS },
    );

    // Assert — nothing of Claude's text is carried, Codex's still is, and the sentence names file, line and name only.
    should(plan.components.filter(item => item.kind === 'instructions').map(item => item.name)).deepEqual([
      'codex-instructions',
    ]);
    should(plan.imported).deepEqual(['claude', 'codex']);
    const note = plan.notes.find(item => item.text.includes('CLAUDE.md, line 3'));
    should(note?.harness).equal('claude');
    should(note?.text)
      .containEql('OPENAI_KEY')
      .and.containEql('WITHOUT these rules')
      .and.containEql('fy secret set NAME');
    should(JSON.stringify(plan)).not.containEql(KEY);
  });

  it('should say a key or a secret, with no name, for a line an older rule refuses', () => {
    const bad = rules('# Rules', `run srv --api-key ${KEY}`);
    const plan = planImport([claude({ instructions: text('/h/.claude/CLAUDE.md', bad) }), codex()], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
    });
    const note = plan.notes.find(item => item.text.includes('CLAUDE.md, line 2'));
    should(note?.text).containEql('A line looks like a key or a secret').and.containEql('WITHOUT these rules');
    should(JSON.stringify(plan)).not.containEql(KEY);
  });

  it('should leave out only the refused allow entry and the refused server, with a note each, and bring the rest', () => {
    // Arrange — Claude Code writes such an entry itself when a person presses "always allow"; one server holds a key in an address.
    const settings = JSON.stringify({
      model: 'claude-opus-5',
      permissions: {
        allow: ['Bash(ls)', `Bash(curl -H "Authorization: Bearer ${KEY}" https://api.example.test/*)`],
        deny: ['Bash(rm -rf:*)'],
      },
    });
    const servers = JSON.stringify({
      mcpServers: {
        good: { command: 'uvx', args: ['notes'] },
        bad: { command: 'srv', args: ['--url', `https://x.example.test/?api_key=${KEY}`] },
      },
    });
    const plan = planImport(
      [
        claude({ settings: text('/h/.claude/settings.json', settings), mcp: text('/h/.claude.json', servers) }),
        codex(),
      ],
      { kits: IMPORT_KITS, digest, starters: TEST_STARTERS },
    );

    // Assert — the file is written without that entry and with the deny list whole; one server stays; each loss is said once.
    const file = plan.files.find(item => item.path === 'components/settings/claude-settings.json');
    should(file).deepEqual({
      kind: 'write',
      path: 'components/settings/claude-settings.json',
      content: `${JSON.stringify({ model: 'claude-opus-5', permissions: { allow: ['Bash(ls)'], deny: ['Bash(rm -rf:*)'] } }, null, 2)}\n`,
    });
    should(plan.components.filter(item => item.kind === 'mcp').map(item => item.name)).deepEqual(['good']);
    should(plan.notes.filter(item => item.text.includes('permissions.allow, entry 2'))).have.length(1);
    should(plan.notes.filter(item => item.text.includes('MCP server “bad”'))).have.length(1);
    should(JSON.stringify(plan)).not.containEql(KEY);
  });

  it('should say that a command is no longer blocked when the refused entry sat in the deny list', () => {
    const settings = JSON.stringify({
      permissions: { allow: ['Bash(ls)'], deny: ['Bash(rm -rf:*)', `Bash(API_TOKEN=${KEY} ls)`] },
    });
    const plan = planImport([claude({ settings: text('/h/.claude/settings.json', settings) }), codex()], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
    });
    const note = plan.notes.find(item => item.text.includes('permissions.deny, entry 2'));
    should(note?.text).containEql('no longer blocked');
    should(JSON.stringify(plan)).not.containEql(KEY);
  });

  it('should say a refused ask entry means the ferret no longer asks, and a whole deny list means none is blocked', () => {
    const settings = JSON.stringify({
      permissions: { allow: ['Bash(ls)'], ask: [`Bash(API_TOKEN=${KEY} ls)`], deny: ['-u', `acme:${KEY}`] },
    });
    const plan = planImport([claude({ settings: text('/h/.claude/settings.json', settings) }), codex()], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
    });
    should(plan.notes.find(item => item.text.includes('permissions.ask, entry 1'))?.text).containEql(
      'Ferrets may now run this command without asking.',
    );
    const whole = plan.notes.find(item => item.text.includes('permissions.deny.'));
    should(whole?.text).containEql('None of the commands in this list is blocked any more.');
    should(JSON.stringify(plan)).not.containEql(KEY);
  });

  it('should say a whole ask list left out means the ferret no longer asks before any command in it', () => {
    const settings = JSON.stringify({ permissions: { ask: ['-u', `acme:${KEY}`] } });
    const plan = planImport([claude({ settings: text('/h/.claude/settings.json', settings) }), codex()], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
    });
    should(plan.notes.find(item => item.text.includes('permissions.ask.'))?.text).containEql(
      'Ferrets may now run the commands in this list without asking.',
    );
  });

  it('should say nothing about permissions for a server called "docs ask", an ask table in Codex or a key in a setting', () => {
    const servers = JSON.stringify({
      mcpServers: {
        'docs ask': { command: 'srv', args: ['--url', `https://x.example.test/?api_key=${KEY}`] },
        'docs deny': { command: 'srv', args: ['--url', `https://y.example.test/?api_key=${KEY}`] },
      },
    });
    const toml = `[permissions]\nask = ["API_TOKEN=${KEY} ls"]\n`;
    const plan = planImport(
      [claude({ mcp: text('/h/.claude.json', servers) }), codex({ settings: text('/h/.codex/config.toml', toml) })],
      { kits: IMPORT_KITS, digest, starters: TEST_STARTERS },
    );
    const server = plan.notes.find(item => item.text.includes('docs ask'));
    should(server).not.be.undefined();
    should(server?.text).not.containEql('without asking').and.not.containEql('blocked any more');
    const denyServer = plan.notes.find(item => item.text.includes('docs deny'));
    should(denyServer).not.be.undefined();
    should(denyServer?.text).not.containEql('without asking').and.not.containEql('blocked any more');
    const table = plan.notes.find(item => item.text.includes('permissions.ask'));
    should(table).not.be.undefined();
    should(table?.text).not.containEql('without asking');
    should(JSON.stringify(plan)).not.containEql(KEY);
  });

  it('should import a text whose lines are only ordinary words, hotkeys and cache keys', () => {
    const fine = rules('# Rules', 'cache-key: node-modules-v2', 'hotkey: Ctrl+Shift+K', 'token: Sha256Digest');
    const plan = planImport([claude({ instructions: text('/h/.claude/CLAUDE.md', fine) }), codex()], {
      kits: IMPORT_KITS,
      digest,
      starters: TEST_STARTERS,
    });
    should(plan.components.filter(item => item.kind === 'instructions')).have.length(1);
    should(plan.notes.some(item => item.text.includes('WITHOUT these rules'))).equal(false);
  });
});
