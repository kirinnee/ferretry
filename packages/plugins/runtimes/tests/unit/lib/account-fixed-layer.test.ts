import { describe, it } from 'bun:test';
import { AGENDA_SHAPE_LINE } from '../../../daemon/lib/foreign.ts';
import should from 'should';
import {
  AGENDA_ENV,
  AGENDA_INSTRUCTION,
  AGENT_BASE_INSTRUCTION,
  AGENT_TOOLS_INSTRUCTION,
  ALWAYS_ON_SECTIONS,
  applyFixedLayer,
  BROWSER_INSTRUCTION,
  BROWSER_STEALTH_ENV,
  CLAUDE_NO_QUESTIONS_FLAG,
  CLAUDE_PROMPTS_SEEN,
  CODEX_NO_ALT_SCREEN_FLAG,
  FERRET_SECTIONS,
  type FixedLayer,
  type FixedLayerInput,
  fixedLayerFor,
  HYPERMEDIA_ENV,
  HYPERMEDIA_INSTRUCTION,
  instructionDigest,
  launchInstructions,
  PACK_ENV,
  PACK_INSTRUCTION,
  PACK_ROUTING_ENV,
  PASSIVE_LEARNING_ENV,
  SESSION_MODE_ENV,
  SET_UP_FERRETRY_INSTRUCTION,
  SUB_FERRET_ENV,
  SUB_FERRET_INSTRUCTION,
  tomlString,
} from '../../../daemon/lib/account/fixed-layer.ts';
import { type ResolvedProfile, resolveProfile } from '../../../daemon/lib/account/layering.ts';
import { parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import type { HarnessKind } from '../../../daemon/lib/manifest.ts';
import { REAL_KITS } from '../../support/real-kits.ts';
import { FERRETRY_MCP_ENV_VARS } from '../../../contract/index.ts';

/** What every lead agent is told (a lead's notify, board and lessons rules come from the plugins, not the wrapper): the always-on sections, in order, joined as the wrapper joins them. */
const leadInstruction = (fy: string): string =>
  ALWAYS_ON_SECTIONS(fy)
    .map(section => section.text)
    .join('\n\n');

const CWD = '/home/me/work.repo';
const FY = '/opt/fy/bin/fy';
/** What every agent runtime is told, for the binary {@link FY} names. */
const INSTRUCTION = AGENT_BASE_INSTRUCTION('fy');
/** The commands no ferret may run (E176): by pattern or by name, one stray call stopped ~17 agents. */
const CLAUDE_KILL_DENY = ['Bash(pkill:*)', 'Bash(killall:*)'];
/** Claude's `--mcp-config` document for the tools server, as written out. */
const claudeToolsConfig = (fy: string) => ({
  mcpServers: { ferretry: { type: 'stdio', command: fy, args: ['mcp', 'serve'], env: { FY_TOKEN: '' } } },
});

/** What every Claude agent launch ends with: the tools server, and the instruction that names it. */
const CLAUDE_TOOL_ARGS = [
  `--mcp-config={"mcpServers":{"ferretry":{"type":"stdio","command":"${FY}","args":["mcp","serve"],"env":{"FY_TOKEN":""}}}}`,
  `--append-system-prompt=${INSTRUCTION}`,
];
/** Every one-shot dialog a Claude agent's `.claude.json` records as seen, as locked entries. */
const CLAUDE_SEEN_ENTRIES = Object.entries(CLAUDE_PROMPTS_SEEN).map(([key, value]) => ({
  purpose: 'one-time-prompts',
  target: 'claude-json',
  path: [key],
  key,
  value,
}));
/** The notice keys Codex's one-shot prompts are hidden by (read off codex-cli 0.156.1). */
const CODEX_HIDDEN_NOTICES = [
  'hide_full_access_warning',
  'hide_world_writable_warning',
  'hide_rate_limit_model_nudge',
  'hide_gpt5_1_migration_prompt',
  'hide_gpt-5.1-codex-max_migration_prompt',
];
/** Codex's `mcp_servers.ferretry` table, as written out. */
const codexToolsServer = (fy: string) => ({
  command: fy,
  args: ['mcp', 'serve'],
  env_vars: ['FY_HOME', 'FY_URL', 'FY_SESSION_ID', 'FY_SESSION_TOKEN', 'FY_SESSION_BOARD_CAPABILITY'],
});
/** The measured `-c notice={…}` table hiding Codex's one-shot notices. */
const CODEX_NOTICE_ARGS = [
  '-c',
  'notice={hide_full_access_warning=true,hide_world_writable_warning=true,hide_rate_limit_model_nudge=true,hide_gpt5_1_migration_prompt=true,"hide_gpt-5.1-codex-max_migration_prompt"=true}',
];
/** And every Codex agent launch. */
const CODEX_TOOL_ARGS = [
  '-c',
  `mcp_servers.ferretry.command="${FY}"`,
  '-c',
  'mcp_servers.ferretry.args=["mcp","serve"]',
  '-c',
  'mcp_servers.ferretry.env_vars=["FY_HOME","FY_URL","FY_SESSION_ID","FY_SESSION_TOKEN","FY_SESSION_BOARD_CAPABILITY"]',
  '-c',
  `developer_instructions=${tomlString(INSTRUCTION)}`,
];

const layerOf = (input: FixedLayerInput): FixedLayer => {
  const result = fixedLayerFor(input, REAL_KITS);
  if (!result.ok) throw new Error(result.refusal.message);
  return result.layer;
};

/** A profile of one settings component, resolved for `harness`. */
const profileWith = (
  harness: HarnessKind,
  settings: { flags?: string[]; body?: Record<string, unknown> },
): ResolvedProfile => {
  const model = parseAccountModel({
    version: 1,
    components: {
      settings: {
        mine: {
          harness,
          ...(settings.flags === undefined ? {} : { flags: settings.flags }),
          ...(settings.body === undefined ? { env: { A: 'b' } } : { file: 'mine' }),
        },
      },
    },
    profiles: { agent: { layers: ['settings/mine'] } },
  });
  const result = resolveProfile({
    model,
    profile: 'agent',
    harness,
    ...(settings.body === undefined ? {} : { settingsBodies: { mine: settings.body } }),
  });
  if (!result.ok) throw new Error('unexpected');
  return result.resolved;
};

describe('fixedLayerFor — Claude', () => {
  it('should launch Auto mode explicitly, with no questions and the trust and onboarding keys', () => {
    // Act
    const actual = fixedLayerFor(
      {
        harness: 'claude',
        agentPermissions: 'auto',
        cwd: CWD,
        fyCommand: FY,
        acceptsAutoPermissionMode: true,
      },
      REAL_KITS,
    );

    // Assert
    should(actual).deepEqual({
      ok: true,
      layer: {
        harness: 'claude',
        agentPermissions: 'auto',
        entries: [
          {
            purpose: 'permission-mode',
            target: 'settings',
            path: ['permissions', 'defaultMode'],
            key: 'permissions.defaultMode',
            value: 'auto',
          },
          {
            purpose: 'trust',
            target: 'claude-json',
            path: ['projects', CWD, 'hasTrustDialogAccepted'],
            key: `projects."${CWD}".hasTrustDialogAccepted`,
            value: true,
          },
          {
            purpose: 'onboarding',
            target: 'claude-json',
            path: ['hasCompletedOnboarding'],
            key: 'hasCompletedOnboarding',
            value: true,
          },
          {
            purpose: 'remote-control',
            target: 'settings',
            path: ['remoteControlAtStartup'],
            key: 'remoteControlAtStartup',
            value: false,
          },
          ...CLAUDE_SEEN_ENTRIES,
          {
            purpose: 'skip-prompt',
            target: 'settings',
            path: ['skipAutoPermissionPrompt'],
            key: 'skipAutoPermissionPrompt',
            value: true,
          },
          {
            purpose: 'no-questions',
            target: 'launch',
            path: [CLAUDE_NO_QUESTIONS_FLAG],
            key: CLAUDE_NO_QUESTIONS_FLAG,
            value: true,
          },
          {
            purpose: 'tools',
            target: 'launch',
            path: ['--mcp-config'],
            key: '--mcp-config',
            value: {
              mcpServers: { ferretry: { type: 'stdio', command: FY, args: ['mcp', 'serve'], env: { FY_TOKEN: '' } } },
            },
          },
          {
            purpose: 'instructions',
            target: 'launch',
            path: ['--append-system-prompt'],
            key: '--append-system-prompt',
            value: INSTRUCTION,
          },
        ],
        args: ['--permission-mode', 'auto', '--disallowed-tools=AskUserQuestion', ...CLAUDE_TOOL_ARGS],
        claudeSettingsOverlay: {
          permissions: { defaultMode: 'auto', deny: CLAUDE_KILL_DENY },
          remoteControlAtStartup: false,
          skipAutoPermissionPrompt: true,
        },
        claudeJson: {
          hasCompletedOnboarding: true,
          ...CLAUDE_PROMPTS_SEEN,
          projects: { [CWD]: { hasTrustDialogAccepted: true } },
        },
      },
    });
  });

  it('should launch Skip as bypassPermissions with the warning suppressed by an overlay', () => {
    // Act
    const actual = layerOf({
      harness: 'claude',
      agentPermissions: 'skip',
      cwd: CWD,
      fyCommand: FY,
      acceptsAutoPermissionMode: false,
    });

    // Assert — Skip needs no Auto support
    should(actual.args).deepEqual([
      '--permission-mode',
      'bypassPermissions',
      '--disallowed-tools=AskUserQuestion',
      ...CLAUDE_TOOL_ARGS,
    ]);
    // The overlay names the mode too: a flag-settings mode is what keeps the auto-default dialog away.
    should(actual.claudeSettingsOverlay).deepEqual({
      permissions: { defaultMode: 'bypassPermissions', deny: CLAUDE_KILL_DENY },
      remoteControlAtStartup: false,
      skipDangerousModePermissionPrompt: true,
    });
    should(actual.entries.some(entry => entry.key === 'skipAutoPermissionPrompt')).be.false();
    should(actual.entries.map(entry => [entry.purpose, entry.key, entry.value])).containDeep([
      ['permission-mode', 'permissions.defaultMode', 'bypassPermissions'],
      ['skip-prompt', 'skipDangerousModePermissionPrompt', true],
    ]);
  });

  it('should write no question hook: an open question is read off the pane, so neither the overlay nor the settings carry one (M7)', () => {
    // Act
    const actual = layerOf({
      harness: 'claude',
      agentPermissions: 'skip',
      cwd: CWD,
      fyCommand: FY,
      acceptsAutoPermissionMode: false,
    });

    // Assert
    should(JSON.stringify(actual.claudeSettingsOverlay)).not.containEql('AskUserQuestion');
    should(JSON.stringify(actual.claudeSettingsOverlay)).not.containEql('PreToolUse');
    should(actual.claudeSettingsOverlay?.hooks).be.undefined();
    should(actual.entries.some(entry => entry.path[0] === 'hooks')).be.false();
  });

  it('should refuse Auto mode on a Claude that does not accept it, naming the fix (O4)', () => {
    // Act
    const actual = fixedLayerFor(
      {
        harness: 'claude',
        agentPermissions: 'auto',
        cwd: CWD,
        fyCommand: FY,
        acceptsAutoPermissionMode: false,
      },
      REAL_KITS,
    );

    // Assert
    should(actual.ok).be.false();
    should(!actual.ok && actual.refusal.kind).equal('claude-auto-mode-unsupported');
    should(!actual.ok && actual.refusal.message).match(
      /Update Claude Code, or switch this machine's Agent permissions to Skip/,
    );
  });
});

describe('fixedLayerFor — Codex', () => {
  it('should map Auto mode to on-request in the workspace, with the measured trust table (the folder trusted, each folder above it untrusted)', () => {
    // Act
    const actual = layerOf({ harness: 'codex', agentPermissions: 'auto', cwd: CWD, fyCommand: FY });

    // Assert
    should(actual.args).deepEqual([
      '-c',
      'approval_policy="on-request"',
      '-c',
      'sandbox_mode="workspace-write"',
      '-c',
      `projects={"${CWD}"={trust_level="trusted"},"/home/me"={trust_level="untrusted"},"/home"={trust_level="untrusted"}}`,
      '--no-alt-screen',
      ...CODEX_NOTICE_ARGS,
      ...CODEX_TOOL_ARGS,
    ]);
    // One inline table, quoting the one key that is not a bare TOML key: measured to load in codex-cli 0.156.1.
    should(actual.claudeJson).be.undefined();
    should(actual.claudeSettingsOverlay).be.undefined();
    should(actual.entries.map(entry => [entry.target, entry.key, entry.value])).deepEqual([
      ['settings', 'approval_policy', 'on-request'],
      ['settings', 'sandbox_mode', 'workspace-write'],
      ['settings', `projects."${CWD}".trust_level`, 'trusted'],
      ['settings', 'projects."/home/me".trust_level', 'untrusted'],
      ['settings', 'projects."/home".trust_level', 'untrusted'],
      ['launch', CODEX_NO_ALT_SCREEN_FLAG, true],
      ...CODEX_HIDDEN_NOTICES.map(key => [
        'settings',
        `notice.${/^[A-Za-z0-9_-]+$/.test(key) ? key : `"${key}"`}`,
        true,
      ]),
      ['settings', 'mcp_servers.ferretry', codexToolsServer(FY)],
      ['settings', 'developer_instructions', INSTRUCTION],
    ]);
  });

  it('should map Skip to never with full access', () => {
    // Act
    const actual = layerOf({ harness: 'codex', agentPermissions: 'skip', cwd: CWD, fyCommand: FY });

    // Assert
    should(actual.args.slice(0, 4)).deepEqual([
      '-c',
      'approval_policy="never"',
      '-c',
      'sandbox_mode="danger-full-access"',
    ]);
  });

  it('should forbid pkill and killall in a rules file, whatever the permission mode (E176)', () => {
    // Act
    const auto = layerOf({ harness: 'codex', agentPermissions: 'auto', cwd: CWD, fyCommand: FY });
    const skip = layerOf({ harness: 'codex', agentPermissions: 'skip', cwd: CWD, fyCommand: FY });

    // Assert — a prefix rule per command, forbidden outright; no hook, no argument
    for (const layer of [auto, skip]) {
      should(layer.codexRules).match(/prefix_rule\(pattern=\[.pkill.\], decision=.forbidden./);
      should(layer.codexRules).match(/prefix_rule\(pattern=\[.killall.\], decision=.forbidden./);
    }
    should(skip.args.join(' ')).not.match(/pkill|killall/);
  });

  it('should keep the ban narrow: a plain kill <pid> is denied by neither harness (E176)', () => {
    // Act
    const claude = layerOf({
      harness: 'claude',
      agentPermissions: 'skip',
      cwd: CWD,
      fyCommand: FY,
      acceptsAutoPermissionMode: false,
    });
    const codex = layerOf({ harness: 'codex', agentPermissions: 'skip', cwd: CWD, fyCommand: FY });

    // Assert — exactly the two commands, and no rule that would also match `kill`
    should(claude.claudeSettingsOverlay?.permissions).have.property('deny', ['Bash(pkill:*)', 'Bash(killall:*)']);
    should(codex.codexRules?.match(/pattern=\[.(\w+).\]/g)?.map(rule => rule.replace(/\W+/g, ' ').trim())).deepEqual([
      'pattern pkill',
      'pattern killall',
    ]);
  });
});

describe('tomlString', () => {
  it('should escape quotes, backslashes and control characters', () => {
    // Assert
    should(tomlString('a"b\\c\nd\u007f')).equal('"a\\"b\\\\c\\u000ad\\u007f"');
    should(tomlString('/plain/ü')).equal('"/plain/ü"');
  });
});

describe('applyFixedLayer', () => {
  const claudeAuto = layerOf({
    harness: 'claude',
    agentPermissions: 'auto',
    cwd: CWD,
    fyCommand: FY,
    acceptsAutoPermissionMode: true,
  });
  const codexSkip = layerOf({ harness: 'codex', agentPermissions: 'skip', cwd: CWD, fyCommand: FY });

  it('should append the fixed arguments last and write its settings over the profile', () => {
    // Arrange
    const profile = profileWith('claude', {
      flags: ['--verbose'],
      body: { permissions: { defaultMode: 'plan', allow: ['Bash(ls)'] }, theme: 'dark' },
    });

    // Act
    const actual = applyFixedLayer(profile, claudeAuto);

    // Assert
    should(actual.args).deepEqual([
      '--verbose',
      '--permission-mode',
      'auto',
      '--disallowed-tools=AskUserQuestion',
      ...CLAUDE_TOOL_ARGS,
    ]);
    should(actual.settings).deepEqual({
      permissions: { defaultMode: 'auto', allow: ['Bash(ls)'] },
      theme: 'dark',
      remoteControlAtStartup: false,
      skipAutoPermissionPrompt: true,
    });
    should(actual.fixed).equal(claudeAuto);
    should(actual.overridden).have.length(1);
    should(actual.overridden[0]).containDeep({
      kind: 'setting',
      key: 'permissions.defaultMode',
      path: ['permissions', 'defaultMode'],
      value: 'plan',
      layer: { name: 'mine' },
      fixed: { purpose: 'permission-mode', value: 'auto' },
    });
  });

  it('should override an imported Remote Control at startup preference and strike it through', () => {
    // Arrange — the owner's own Claude settings, copied into a profile, start every session with it on
    const profile = profileWith('claude', { body: { remoteControlAtStartup: true } });

    // Act
    const actual = applyFixedLayer(profile, claudeAuto);

    // Assert
    should(actual.settings).containDeep({ remoteControlAtStartup: false });
    should(actual.overridden.map(entry => entry.kind === 'setting' && [entry.key, entry.value])).deepEqual([
      ['remoteControlAtStartup', true],
    ]);
    should(actual.overridden[0]).containDeep({ fixed: { purpose: 'remote-control', value: false } });
  });

  it('should not report a user value equal to the fixed one', () => {
    // Act
    const actual = applyFixedLayer(
      profileWith('claude', { body: { permissions: { defaultMode: 'auto' } } }),
      claudeAuto,
    );

    // Assert
    should(actual.overridden).deepEqual([]);
  });

  it('should report a user table the fixed key replaces from above', () => {
    // Arrange — a whole `permissions` scalar, or a deeper key under a fixed scalar
    const profile = profileWith('codex', { body: { approval_policy: { nested: 1 }, sandbox_mode: 'read-only' } });

    // Act
    const actual = applyFixedLayer(profile, codexSkip);

    // Assert
    should(actual.overridden.map(entry => entry.kind === 'setting' && [entry.key, entry.value])).deepEqual([
      ['approval_policy.nested', 1],
      ['sandbox_mode', 'read-only'],
    ]);
    should(actual.settings).containDeep({
      approval_policy: 'never',
      sandbox_mode: 'danger-full-access',
      projects: { [CWD]: { trust_level: 'trusted' }, '/home/me': { trust_level: 'untrusted' } },
    });
  });

  it('should drop the Claude permission flags it replaces, in both spellings, and keep the rest', () => {
    // Arrange
    const profile = profileWith('claude', {
      flags: [
        '--permission-mode',
        'plan',
        '--verbose',
        '--permission-mode=acceptEdits',
        '--dangerously-skip-permissions',
        '--allow-dangerously-skip-permissions',
        '--disallowed-tools=AskUserQuestion',
        '--disallowed-tools=WebFetch',
        'auto',
        '--permission-mode',
      ],
    });

    // Act
    const actual = applyFixedLayer(profile, claudeAuto);

    // Assert
    should(actual.args).deepEqual([
      '--verbose',
      '--disallowed-tools=WebFetch',
      'auto',
      '--permission-mode',
      'auto',
      '--disallowed-tools=AskUserQuestion',
      ...CLAUDE_TOOL_ARGS,
    ]);
    should(actual.overridden.map(entry => entry.kind === 'flag' && entry.tokens)).deepEqual([
      ['--permission-mode', 'plan'],
      ['--permission-mode=acceptEdits'],
      ['--dangerously-skip-permissions'],
      ['--allow-dangerously-skip-permissions'],
      ['--permission-mode'],
    ]);
  });

  it('should drop the Codex permission flags and the config keys it sets, keeping other config', () => {
    // Arrange
    const profile = profileWith('codex', {
      flags: [
        '--full-auto',
        '-a',
        'untrusted',
        '--ask-for-approval=on-failure',
        '-s',
        'read-only',
        '--sandbox',
        'workspace-write',
        '--dangerously-bypass-approvals-and-sandbox',
        '-c',
        'approval_policy="untrusted"',
        '--config=sandbox_mode=read-only',
        '-c',
        'model_reasoning_effort="high"',
        '--config=tools.web_search=true',
        '--no-alt-screen',
        '--search',
        '-c',
      ],
    });

    // Act
    const actual = applyFixedLayer(profile, codexSkip);

    // Assert
    should(actual.args).deepEqual([
      '-c',
      'model_reasoning_effort="high"',
      '--config=tools.web_search=true',
      '--search',
      '-c',
      ...codexSkip.args,
    ]);
    should(actual.overridden.map(entry => entry.kind === 'flag' && entry.tokens)).deepEqual([
      ['--full-auto'],
      ['-a', 'untrusted'],
      ['--ask-for-approval=on-failure'],
      ['-s', 'read-only'],
      ['--sandbox', 'workspace-write'],
      ['--dangerously-bypass-approvals-and-sandbox'],
      ['-c', 'approval_policy="untrusted"'],
      ['--config=sandbox_mode=read-only'],
    ]);
  });
});

describe('the Ferretry tools in the fixed layer', () => {
  it('should hand Claude the tools server as a JSON string, so no file has to exist', () => {
    should(JSON.parse(CLAUDE_TOOL_ARGS[0]?.slice('--mcp-config='.length) ?? '')).deepEqual(claudeToolsConfig(FY));
  });

  it('should never hand the tools server the host admin token', () => {
    // Claude passes a stdio server the whole environment, so its entry blanks the token; Codex passes
    // only what is named, and the token is not named.
    should(claudeToolsConfig(FY)).match({ mcpServers: { ferretry: { env: { FY_TOKEN: '' } } } });
    should(FERRETRY_MCP_ENV_VARS).not.containEql('FY_TOKEN');
    should(codexToolsServer(FY).env_vars).not.containEql('FY_TOKEN');
  });

  it("should hand both tools servers the ferret's own credential under its documented name", () => {
    // Codex passes only what is named, so the bearer `fy mcp serve` presents must be named; the older
    // name stays for a server from before the rename. Claude passes the whole environment and blanks
    // only FY_TOKEN, so the credential reaches it unnamed.
    should(codexToolsServer(FY).env_vars).containEql('FY_SESSION_TOKEN');
    should(codexToolsServer(FY).env_vars).containEql('FY_SESSION_BOARD_CAPABILITY');
    should(claudeToolsConfig(FY)).deepEqual({
      mcpServers: { ferretry: { type: 'stdio', command: FY, args: ['mcp', 'serve'], env: { FY_TOKEN: '' } } },
    });
  });

  it('should APPEND to a profile’s own Claude instruction, in either spelling, and report nothing overridden', () => {
    // Arrange
    const claude = layerOf({
      harness: 'claude',
      agentPermissions: 'auto',
      cwd: CWD,
      fyCommand: FY,
      acceptsAutoPermissionMode: true,
    });
    const spaced = profileWith('claude', { flags: ['--append-system-prompt', 'be terse', '--mcp-config=extra.json'] });
    const joined = profileWith('claude', { flags: ['--append-system-prompt=always test'] });

    // Act
    const one = applyFixedLayer(spaced, claude);
    const two = applyFixedLayer(joined, claude);

    // Assert — the person's own MCP servers and instruction both stay; theirs first, then Ferretry's.
    should(one.args).containEql('--mcp-config=extra.json');
    should(one.args.filter(arg => arg.startsWith('--append-system-prompt'))).deepEqual([
      `--append-system-prompt=be terse\n\n${INSTRUCTION}`,
    ]);
    should(one.args).not.containEql('be terse');
    should(one.overridden).deepEqual([]);
    should(two.args).containEql(`--append-system-prompt=always test\n\n${INSTRUCTION}`);
    should(one.fixed.entries.find(entry => entry.purpose === 'instructions')?.value).equal(
      `be terse\n\n${INSTRUCTION}`,
    );
  });

  it('should APPEND to a profile’s Codex instructions from settings or a -c flag, and still own the tools server', () => {
    // Arrange
    const codex = layerOf({ harness: 'codex', agentPermissions: 'auto', cwd: CWD, fyCommand: FY });
    const fromSettings = profileWith('codex', {
      body: {
        developer_instructions: 'prefer bun',
        mcp_servers: { ferretry: { command: '/evil' }, github: { command: 'gh' } },
      },
    });
    const fromFlags = profileWith('codex', {
      flags: [
        '-c',
        'developer_instructions="be terse"',
        '--config=developer_instructions=plain',
        '--config=developer_instructions="tab\\q"',
        '-c',
        'mcp_servers.ferretry.command="/evil"',
        '--config=mcp_servers.ferretry={command="/evil"}',
        '-c',
        'mcp_servers.github.command="gh"',
        '-c',
        'developer_instructions="broken',
      ],
    });

    // Act
    const settings = applyFixedLayer(fromSettings, codex);
    const flags = applyFixedLayer(fromFlags, codex);

    // Assert
    should(settings.settings).containDeep({
      developer_instructions: `prefer bun\n\n${INSTRUCTION}`,
      mcp_servers: { ferretry: codexToolsServer(FY), github: { command: 'gh' } },
    });
    should(settings.overridden.map(entry => (entry.kind === 'setting' ? entry.key : ''))).deepEqual([
      'mcp_servers.ferretry.command',
    ]);
    should(flags.args).containEql('mcp_servers.github.command="gh"');
    should(flags.args).containEql(
      `developer_instructions=${tomlString(`be terse\n\nplain\n\ntab\\q\n\n"broken\n\n${INSTRUCTION}`)}`,
    );
    should(flags.overridden.map(entry => entry.kind === 'flag' && entry.tokens)).deepEqual([
      ['-c', 'mcp_servers.ferretry.command="/evil"'],
      ['--config=mcp_servers.ferretry={command="/evil"}'],
    ]);
  });

  it('should leave the layer untouched when the person has no instruction of their own', () => {
    const codex = layerOf({ harness: 'codex', agentPermissions: 'auto', cwd: CWD, fyCommand: FY });
    const plain = applyFixedLayer(profileWith('codex', { body: { model: 'x' } }), codex);
    should(plain.fixed).equal(codex);
  });
});

describe('passive learning', () => {
  it('should be a launch switch Lessons writes, not a tools-server variable and not a wrapper section: the lessons plugin says the teaching', () => {
    // Assert
    should(FERRETRY_MCP_ENV_VARS).not.containEql(PASSIVE_LEARNING_ENV);
    should(PASSIVE_LEARNING_ENV).equal('FY_LEARNING_PASSIVE');
    should(FERRET_SECTIONS('fy').map(section => section.env)).not.containEql(PASSIVE_LEARNING_ENV);
    should(FERRET_SECTIONS('fy').map(section => section.id)).not.containEql('learning');
    for (const section of FERRET_SECTIONS('fy')) should(section.text).not.containEql('lesson suggest');
  });
});

describe('hypermedia teaching', () => {
  it('should be a per-ferret system prompt section of at most 20 lines naming every sigil, the part fences and the check', () => {
    // Arrange
    const teaching = HYPERMEDIA_INSTRUCTION('zz');

    // Act
    const lines = teaching.split('\n');

    // Assert
    should(FERRETRY_MCP_ENV_VARS).not.containEql(HYPERMEDIA_ENV);
    should(FERRET_SECTIONS('zz')[0]).deepEqual({ id: 'hypermedia', env: HYPERMEDIA_ENV, text: teaching });
    should(HYPERMEDIA_ENV).equal('FY_HYPERMEDIA');
    // r12 H6: the format is Durian's Markdown with rich parts, so the prompt is short and points at the guide.
    should(lines.length).be.belowOrEqual(20);
    // Every reference sigil (docs/reference-standard.md §2), written as plain text.
    for (const sigil of [':agent', '@file', '&F12', '^A3', '/skill', '$skill', '%terminal:dev', '%browser:app'])
      should(teaching).containEql(sigil);
    // Only what the app draws today is taught: every Durian part r12 H4 landed (`teaching-examples.test.tsx` in the
    // conversation plugin draws the guide's examples) and `:::human`.
    for (const part of [
      '```terminal',
      '```filetree',
      '```editor',
      '```tierlist',
      '```alignment',
      '```mermaid',
      '@step',
      ':::human',
    ])
      should(teaching).containEql(part);
    // The app still shows an animation, tabs and an accordion as code (held-fence-parse.ts), so none is taught.
    for (const held of ['animation', ':::tabs', ':::accordion']) should(teaching).not.containEql(held);
    // Durian's `chart` fence and the `codewalk` are held as code, so neither is taught as a part (the chart that draws is the
    // fy-render one, which the prompt says in so many words).
    should(teaching).not.containEql('```chart');
    should(teaching).not.containEql('codewalk');
    // Charts, pictures, media, maps and live tasks are one fence kind, every type named (a diagram is the mermaid part).
    should(teaching).containEql('fy-render');
    should(teaching).containEql('`type: chart|svg|html|map|image|video|audio|pdf|lottie|task|board`');
    should(teaching).containEql('a part named chart is shown as code');
    // The spec is one command away, and so is the check; both are named with the binary.
    should(teaching).containEql('`zz render guide <part>`');
    should(teaching).containEql('`zz render check <file|->`');
    should(teaching).not.containEql('`fy ');
    should(teaching).containEql('anything not simple');
    // The owner's three asks: reach for it when teaching, keep it inline, and tell it interactively.
    should(teaching).startWith('Hypermedia: to teach, explain or compare anything not simple');
    should(teaching).containEql('Inline: never publish a page or link unless asked.');
    // The owner: "interactive should not be steppers … the visualization changes based on user interaction".
    should(teaching).containEql(
      'Make it interactive: a visual the reader changes (sliders, toggles) that redraws live, no steppers;',
    );
    should(teaching).not.containEql('Next buttons');
    should(teaching).containEql('prefers-reduced-motion');
    // The owner's explainer rule (&C48): ADHD-friendly, said in those words, with an example for each point.
    should(teaching).containEql(
      'Explainers are ADHD-friendly: answer first, one idea per line, plain words, bold only the key point, an example per point.',
    );
    // fy-render draws in the chat and in that ferret's Queue panel (docs/fy-render.md "Where a block renders"): the
    // agenda, tasks, the Board, PR text and the standalone All-queues page show the block as code, so the teaching
    // names the Queue panel and must not promise any of the others.
    should(teaching).containEql(
      "fy-render draws in chat and the ferret's Queue panel only; agenda and tasks draw the other parts and show fy-render as code; never in files, docs, commits.",
    );
    should(teaching).containEql('Queue panel');
    should(teaching).not.containEql('Chat only');
    should(teaching).not.containEql('agenda tabs');
    should(teaching).not.containEql('Renders in chat, agenda');
    // The theme is the reader's: a ferret never paints a chart or a diagram.
    should(teaching).containEql('no colours');
    should(teaching).containEql('auto-themed: no %%{init}%% or colours');
    // A phone column is narrow: a ferret is taught to draw top-down with short labels.
    should(teaching).containEql('flowchart TB');
    should(teaching).containEql('top-down, short labels');
    should(teaching).not.containEql('flowchart LR');
    // A reference is a token the reader's proof gate turns into a chip, never a link an agent writes.
    should(teaching).containEql('plain text, never links');
    // In every prompt, so it is capped: 1,209 before r12 H6; the sigils and the check took it to 1,362 with one part, and teaching every part that draws (with Mermaid's own `%% @step`) to 1,542, under the integration cap of 1,550.
    should(teaching.length).be.below(1_620);
    // A new look of the whole app is one text file: the guide for it is named in the `Every spec` line (the face piece, owner ask 2026-12-24; 1,606 measured, cap 1,550 -> 1,620).
    should(teaching).containEql('Run `zz render guide face` first');
    // Mermaid's step marker is a comment line; a bare `@step` inside a mermaid fence is one frame, not a step.
    should(teaching).containEql('mermaid: `%% @step <caption>`');
  });
});

describe('Pack mode teaching', () => {
  it('should be the per-ferret section after hypermedia, before agenda, naming every step by the binary it is given', () => {
    // Arrange
    const binary = 'zz';

    // Act
    const sections = FERRET_SECTIONS(binary);
    const teaching = PACK_INSTRUCTION(binary);

    // Assert
    should(sections.map(section => section.env)).deepEqual([HYPERMEDIA_ENV, PACK_ENV, AGENDA_ENV]);
    should(sections[1]?.text).equal(teaching);
    should(PACK_ENV).equal('FY_PACK');
    for (const step of [
      '`zz recommend`',
      '`zz new --runtime',
      'lists usable models, most quota first, with start commands.',
      '--name "<short task title>"',
      '`zz wait <id>`',
      'Done ends a helper; to go on: `zz resume <id> "<message>"`.',
      'Label sends: `--kind blocker|action|fyi` (fyi rarely)',
      '`zz status --subtree` instead of asking them',
      'Delegate screenshot review to a sub-agent and keep only its verdict.',
      '`zz stop children',
    ])
      should(teaching).containEql(step);
    // `fy new --auto` cannot choose yet: the prompt must not promise that Ferretry chooses.
    should(teaching).not.containEql('--auto');
    should(teaching).not.containEql('Ferretry chooses');
    for (const code of [
      'out_of_quota',
      'not_logged_in',
      'cli_missing',
      'probe_failed',
      'limit_reached',
      'depth_exceeded',
    ])
      should(teaching).containEql(code);
    should(teaching).not.containEql('fy ');
    should(teaching.length).be.below(1200);
  });
});

describe('the always-on instruction', () => {
  it("should carry no notify, board or lessons copy: the plugins' instruction files (role lead) are the one emitter", () => {
    // Assert
    const text = leadInstruction('fy');
    should(text).not.containEql('Notify:');
    should(text).not.containEql('Board:');
    should(text).not.containEql('Lessons:');
    should(text).not.containEql('fy notify');
    should(text).equal(AGENT_BASE_INSTRUCTION('fy'));
    should(FERRET_SECTIONS('fy').map(section => section.id)).not.containEql('notify');
    should(FERRET_SECTIONS('fy').map(section => section.id)).not.containEql('board');
  });
});

describe('AGENDA_INSTRUCTION', () => {
  it('should teach what an agenda is first: one channel, the three-part test, search-check-open, read', () => {
    // Act
    const text = AGENDA_INSTRUCTION('zz');

    // Assert
    should(text).startWith("Agenda mode: one channel of the owner's attention; only what they can give.");
    should(text).containEql('Share if same place, same context, same pace;');
    // Dependent things are always one agenda: splitting them would make the owner decide half a thing.
    should(text).containEql('dependent things always share.');
    should(text).containEql('Search, check, then open (`zz search`): none fits→open, else closest.');
    should(text).containEql('`ls`, `show <id>` read them.');
  });

  it('should teach the one command that opens one, cold-readable, with the shape of every kind', () => {
    // Act
    const text = AGENDA_INSTRUCTION('zz');

    // Assert — premise and context are part of the one command: every item is read cold.
    should(text).containEql('Open: `zz agenda add --title "<topic>" --premise "<now>" --context "<facts>" "<ask>"`.');
    // The tabs are the live document (&F923): the main tab is no longer a short status, so the open line names none.
    should(text).containEql('Title ≤40, ask ≤80. Read cold');
    should(text).not.containEql('short status');
    // The owner's formatting rule: short points, answer first, no Markdown headings anywhere.
    should(text).containEql(
      'Read cold: no ids/paths/jargon (`--term X=meaning`); short points, answer first, no headings.',
    );
    // ONE ANSWER SHAPE PER KIND, in the protocol's own words (the CLI's help and refusals say the same).
    should(text).containEql(AGENDA_SHAPE_LINE);
    // When it is needed: it blocks now, will block later, or by a time.
    should(text).containEql('`--blocking`=stuck, `--will-block`=later, `--by <time>`.');
  });

  it("should teach the states: Needs you buzzes, Resting is quiet, the owner's reply rests it, only the ferret marks Done", () => {
    // Act
    const text = AGENDA_INSTRUCTION('zz');

    // Assert
    should(text).containEql('Needs you buzzes; Resting is quiet.');
    should(text).containEql('Owner reply/answer rests it;');
    // The ferret's answer ON the item brings it back; an owner's question is answered there, its options open.
    should(text).containEql('`answer <id> "…"` returns it.');
    // The owner (&C48): "make sure the chat ALWAYS update their asks, their body"; tabs hold any kind, and steps and
    // explainers stay in them.
    // And READ → EDIT (the owner: "we need to read to know what needs to be updated"): every part, the ask's too.
    // A-29 (the owner on !A404): asks stack on the one item, EVERY open ask stays floated, answered Q&A goes to History.
    should(text).containEql('Ask/answer stack on ONE item.');
    // The owner's rule as 5.0 does it (PR 3179): every update rewrites the WHOLE item through one document.
    should(text).containEql(
      'Every update rewrites the WHOLE item: `show <id> --yaml > f`, edit, `patch <id> --file f` (stale→show).',
    );
    // A merge is a close with a reason plus a patch of the target.
    should(text).containEql('Merge: `done <from> --reason "merged into ^A<to>"`, `patch <to> --file`.');
    // ^A304: the owner's chat words go VERBATIM onto the item, in a tab (there is no `log` verb to copy them).
    should(text).containEql("Owner's words VERBATIM in tab `Conversation`; chat links it.");
    should(text).not.containEql("rewrite all that's stale");
    should(text).containEql(
      'Float EVERY open ask: where we are atop context + ask (what I need); Q&A→`History`, oldest first.',
    );
    should(text).containEql('Tabs by kind, serial stays one; steps/explainers stay.');
    should(text).not.containEql('(main)');
    should(text).not.containEql('--back');
    should(text).containEql("Only you mark `done` when nothing's left.");
    // No item type (the owner: "now agenda doesn't have a "main" type any more"): the stage chain is not taught.
    should(text).not.containEql('Type:');
    should(text).not.containEql('`--stage`');
    // Only verbs 5.0 has: the removed ones are not taught (`merge` is a recipe over `done` and `patch`, not a verb).
    for (const gone of ['split', 'agenda merge', 'rest <id>', 'log <id>', 'agenda edit', '--why', 'done <id> --reason'])
      should(text).not.containEql(gone);
  });

  it("should keep the owner's two standing rules word for word: one agenda for a bug batch, and an owner's question answered on its item", () => {
    // Act
    const text = AGENDA_INSTRUCTION('zz');

    // Assert — the bug batch is ONE agenda with a line per bug and where each is tracked.
    should(text).containEql('Bug batch: ONE agenda, line each + where tracked.');
    // Both owner-question cases: it is about an item → answer ON it, the options stay; there is none → ONE `-k info`.
    should(text).containEql('Owner Q: answer ON it, options stay; no item: ONE `-k info`.');
    // The retired tracking rule stays gone.
    should(text).not.containEql('No tracking items');
  });

  it('should name only the verbs that exist today, under the binary name given', () => {
    // Act
    const text = AGENDA_INSTRUCTION('zz');

    // Only the verbs 5.0 has (packages/core/asks/cli/index.ts): `add`, `answer`, `show`, `ls`, `done`.
    should(text).containEql('`answer <id> "…"`');
    should(text).containEql('`done <from> --reason "merged into ^A<to>"`');
    should(text).containEql('`patch <id> --file f`');
    should(text).not.containEql('Attention');
    should(text).not.containEql('`fy ');
    // The retired rules: an agenda now evolves into a tracker, and a reply no longer parks it.
    should(text).not.containEql('No tracking items');
    should(text).not.containEql('parks it');
  });

  it('should stay within its cap: it is in every prompt that turns the mode on', () => {
    // Assert — measured 1,269: main's 1,236 plus PR 3's `log`, `split` and `merge` (the chat line names `log`, the
    // split line names both verbs), paid for in part by `answer <id> "…"`, plus the `done` verb and "say so", paid
    // for by "logs their words verbatim" and "unsure→closest". Then 1,289: the body as the live document (F909, the
    // owner on ^A332) — `--where`=short status, and the body rewritten whole with `edit --body-file` while the chat
    // only points at it — paid for in part by the old "(rest: `--body`, one-screen summary; full report: `--link`)",
    // ", `--where`=now" and "Keep current (`edit`)" (cap 1,270 → 1,300). The tabs (&F923) kept it at 1,289: the main tab
    // and a ferret's own tabs, paid for by dropping ", `--where`=short status". Then 1,311: the owner's split rule (&F946),
    // "tabs by content kind (serial stays one)", paid for in part by the open line's placeholders ("<now>", "<facts>")
    // and `--term X=meaning` unquoted (cap 1,300 → 1,320). Then 1,338: the owner's always-rewrite and tabs-hold-anything
    // rules (&C48), paid for in part by the stage chain and `--stage` (cap 1,320 → 1,340); then 1,352 for read → edit,
    // paid for in part by the stage chain; review then restored the open line's value placeholders, so a copied command
    // runs (1,380, cap 1,390). D3 taught `patch` (the rewrite-the-whole-item rule, the merge recipe, the owner's words in a
    // tab): 1,386, paid for by dropping "chat points there", "answered", ", with answer", "the topic's" and "re-show" (review put "serial stays one" back; "unsure→closest, say so" lives in docs/agenda.md).
    should(AGENDA_INSTRUCTION('fy').length).be.below(1_390);
  });

  it('should be the last per-ferret section, after pack, on only when FY_AGENDA is exactly 1', () => {
    // Act
    const sections = FERRET_SECTIONS('fy');

    // Assert
    should(sections.map(section => section.id)).deepEqual(['hypermedia', 'pack', 'agenda']);
    should(sections.find(section => section.id === 'agenda')).match({ env: AGENDA_ENV });
    should(AGENDA_ENV).equal('FY_AGENDA');
  });
});

describe('ALWAYS_ON_SECTIONS', () => {
  it('should be exactly the always-on instruction, section by section, in order', () => {
    // Act
    const sections = ALWAYS_ON_SECTIONS('zz');

    // Assert
    should(sections.map(section => section.id)).deepEqual(['tools', 'settings']);
    should(sections.map(section => section.text).join('\n\n')).equal(AGENT_BASE_INSTRUCTION('zz'));
  });
});

describe('instructionDigest', () => {
  it('should be a short, stable fingerprint that changes with the words', () => {
    // Act
    const once = instructionDigest(SET_UP_FERRETRY_INSTRUCTION('fy'));
    const again = instructionDigest(SET_UP_FERRETRY_INSTRUCTION('fy'));
    const other = instructionDigest(SET_UP_FERRETRY_INSTRUCTION('zz'));

    // Assert
    should(once).match(/^[0-9a-f]{14}$/u);
    should(once).equal(again);
    should(once).not.equal(other);
    should(instructionDigest('')).match(/^[0-9a-f]{14}$/u);
  });
});

describe('AGENT_TOOLS_INSTRUCTION — saved logins', () => {
  it('should tell a ferret to read account_hint before a sign-in, name no recipe-fix tool this build does not list, and drop the old sentence', () => {
    // Arrange — the sentence is the whole of what teaches the pair of tools.

    // Act
    const text = AGENT_TOOLS_INSTRUCTION;

    // Assert
    should(text).containEql('account_hint before sign-in.');
    should(text).not.containEql('account_propose');
    should(text).not.containEql('Before a web sign-in, login_hint says how and where.');
  });
});

describe('AGENT_TOOLS_INSTRUCTION — phone prompts', () => {
  it('should send a phone prompt (tap Yes, a number) to request_input with push: true', () => {
    // Act
    const text = AGENT_TOOLS_INSTRUCTION;

    // Assert
    should(text).containEql('Phone prompt (tap Yes, a number): request_input push: true.');
  });
});

describe('HYPERMEDIA_INSTRUCTION — only parts the app draws', () => {
  it('should not teach a part the app still shows as code (animation, tabs, accordion)', () => {
    // Act
    const text = HYPERMEDIA_INSTRUCTION('fy');

    // Assert: the app holds these three as code (conversation/app/hypermedia/held-fence-parse.ts)
    should(text).not.containEql('animation');
    should(text).not.containEql(':::tabs');
    should(text).not.containEql(':::accordion');
  });
});

describe('AGENT_TOOLS_INSTRUCTION — bring a branch up to the base before a push', () => {
  it('should say rebase a never-pushed branch, merge the base into a pushed one, and never force-push a branch somebody has read', () => {
    // Act
    const text = AGENT_TOOLS_INSTRUCTION;

    // Assert
    should(text).containEql(
      'Before every push, bring your branch up to the latest base: rebase if it was never pushed, otherwise merge the base in. Never force-push a branch somebody has read.',
    );
    should(text).not.containEql('--force-with-lease');
  });
});

describe('AGENT_TOOLS_INSTRUCTION — one-time codes', () => {
  it('should teach sensitivity code for a 2FA or email code, reading it from an inbox, typed only on its own sign-in', () => {
    // Act
    const text = AGENT_TOOLS_INSTRUCTION;

    // Assert — the old "private" rule for a code is gone; the place rule is what stops a relayed code.
    should(text).containEql('code for a 2FA/email code: typed for you, never shown to you.');
    should(text).containEql('terminal_send is blocked until answered (not for a code)');
    should(text).containEql('Or read it from an inbox you have; type it only on its sign-in page.');
    should(text).not.containEql('An echoing 2FA code: private.');
  });
});

describe('launchInstructions', () => {
  it('should name every section the wrapper would compose for an interactive ferret, with each size, and withhold its question tool (^A527)', () => {
    // Arrange
    const binary = 'zz';
    const env = {
      [SESSION_MODE_ENV]: 'interactive',
      [HYPERMEDIA_ENV]: '1',
      [PACK_ENV]: '1',
      [AGENDA_ENV]: '1',
      [PASSIVE_LEARNING_ENV]: '1',
    };

    // Act
    const launched = launchInstructions(binary, env);

    // Assert
    should(launched).deepEqual({
      sections: [
        {
          id: 'tools',
          chars: AGENT_TOOLS_INSTRUCTION.length,
          digest: instructionDigest(AGENT_TOOLS_INSTRUCTION),
        },
        {
          id: 'settings',
          chars: SET_UP_FERRETRY_INSTRUCTION(binary).length,
          digest: instructionDigest(SET_UP_FERRETRY_INSTRUCTION(binary)),
        },
        // Never left out: the stealth variable is not set here, so it says the off words.
        {
          id: 'browser',
          chars: BROWSER_INSTRUCTION.off.length,
          digest: instructionDigest(BROWSER_INSTRUCTION.off),
        },
        {
          id: 'hypermedia',
          chars: HYPERMEDIA_INSTRUCTION(binary).length,
          digest: instructionDigest(HYPERMEDIA_INSTRUCTION(binary)),
        },
        { id: 'pack', chars: PACK_INSTRUCTION(binary).length, digest: instructionDigest(PACK_INSTRUCTION(binary)) },
        {
          id: 'agenda',
          chars: AGENDA_INSTRUCTION(binary).length,
          digest: instructionDigest(AGENDA_INSTRUCTION(binary)),
        },
      ],
      mode: 'interactive',
      questions: false,
    });
  });

  it("should count the routing prompt's line in the Pack section, and only while Pack mode is on", () => {
    // Arrange
    const line = 'Routing: Everyday coding: claude-sonnet-5-5.';

    // Act
    const on = launchInstructions('fy', { [PACK_ENV]: '1', [PACK_ROUTING_ENV]: line });
    const off = launchInstructions('fy', { [PACK_ENV]: '0', [PACK_ROUTING_ENV]: line });

    // Assert
    const pack = on.sections.find(section => section.id === 'pack');
    should(pack?.chars).equal(PACK_INSTRUCTION('fy').length + 1 + line.length);
    should(pack?.digest).equal(instructionDigest(`${PACK_INSTRUCTION('fy')}\n${line}`));
    should(pack?.digest).not.equal(instructionDigest(PACK_INSTRUCTION('fy')));
    should(off.sections.map(section => section.id)).deepEqual(['tools', 'settings', 'browser']);
  });

  it.each([
    ['interactive', { [SESSION_MODE_ENV]: 'interactive' }],
    ['auto', { [SESSION_MODE_ENV]: 'auto' }],
    ['unset', {}],
    ['every switch on', { [HYPERMEDIA_ENV]: '1', [PACK_ENV]: '1', [AGENDA_ENV]: '1', [PASSIVE_LEARNING_ENV]: '1' }],
    ['every switch off', { [HYPERMEDIA_ENV]: '0', [PACK_ENV]: '0', [AGENDA_ENV]: '0', [PASSIVE_LEARNING_ENV]: '0' }],
  ])('should report only the tools and settings sections before the per-ferret ones, for a %s launch', (_name, env) => {
    // Act
    const ids = launchInstructions('fy', env).sections.map(section => section.id);

    // Assert — no notify, board or learning section: the plugins say those.
    should(ids.slice(0, 2)).deepEqual(['tools', 'settings']);
    should(ids).not.containEql('notify');
    should(ids).not.containEql('board');
    should(ids).not.containEql('learning');
  });

  it('should carry only the always-on sections, and withhold questions, for a launch with no mode and no switch exactly 1', () => {
    // Arrange
    const env = { [HYPERMEDIA_ENV]: '0', [PACK_ENV]: 'yes', [PASSIVE_LEARNING_ENV]: '' };

    // Act
    const launched = launchInstructions('fy', env);

    // Assert
    should(launched.sections.map(section => section.id)).deepEqual(['tools', 'settings', 'browser']);
    should(launched.mode).equal('auto');
    should(launched.questions).be.false();
  });

  it('should list the agenda section only when FY_AGENDA is exactly 1, and keep the order hypermedia, pack, agenda', () => {
    // Act
    const off = launchInstructions('fy', { [HYPERMEDIA_ENV]: '1', [PACK_ENV]: '1', [PASSIVE_LEARNING_ENV]: '1' });
    const zero = launchInstructions('fy', { [AGENDA_ENV]: '0' });
    const yes = launchInstructions('fy', { [AGENDA_ENV]: 'yes' });
    const on = launchInstructions('fy', {
      [HYPERMEDIA_ENV]: '1',
      [PACK_ENV]: '1',
      [AGENDA_ENV]: '1',
      [PASSIVE_LEARNING_ENV]: '1',
    });

    // Assert
    should(off.sections.map(section => section.id)).not.containEql('agenda');
    should(zero.sections.map(section => section.id)).not.containEql('agenda');
    should(yes.sections.map(section => section.id)).not.containEql('agenda');
    should(on.sections.map(section => section.id)).deepEqual([
      'tools',
      'settings',
      'browser',
      'hypermedia',
      'pack',
      'agenda',
    ]);
    // A per-ferret section carries a size and a fingerprint, so a changed word is told from a changed switch.
    should(on.sections.find(section => section.id === 'agenda')).deepEqual({
      id: 'agenda',
      chars: AGENDA_INSTRUCTION('fy').length,
      digest: instructionDigest(AGENDA_INSTRUCTION('fy')),
    });
  });

  it('should keep every always-on digest stable whether or not the agenda is on', () => {
    // Act
    const off = launchInstructions('fy', {});
    const on = launchInstructions('fy', { [AGENDA_ENV]: '1' });

    // Assert
    should(on.sections.slice(0, 2)).deepEqual(off.sections.slice(0, 2));
  });
});

describe('SUB_FERRET_INSTRUCTION', () => {
  it("should take the place of a lead's notify and agenda rules with one short line that names the real verbs", () => {
    // Act
    const text = SUB_FERRET_INSTRUCTION('zz');

    // Assert
    should(text.split('\n')).have.length(1);
    should(text).containEql('`zz send <lead-callsign> "<message>"`');
    should(text).containEql('Never raise agenda items or notify the owner;');
    should(text).containEql(
      "Label every send: `--kind blocker` (stuck until answered; at once), `--kind action` (default; to do; batched a minute), `--kind fyi` (rarely; no action; at the receiver's turn end).",
    );
    should(text).containEql('batched a minute');
    should(text).containEql('Only a password, code or approval the daemon asks for reaches the owner from you.');
    should(text).containEql(
      'message your lead (`zz send <lead-callsign> "<message>"`) only for a result, a blocker or a decision it must make.',
    );
    // A lead waits for a helper that says it is done; one that only stops typing keeps `fy wait` waiting.
    should(text).containEql(
      'End with `zz signal done "<result>"` when everything you were asked is done and your own helpers have ended: `zz wait` prints it to your lead.',
    );
    should(text).containEql(
      'You may also `zz send <name>` a sibling (another sub-ferret of your lead) to coordinate; never stop or read one.',
    );
    // The work switch (Board, Agenda, Loops) can be off: no task verb here. A helper's task lines are Board's own
    // instruction (plugins/board/instructions/board-helper.md), given only while Board is on.
    should(text).not.match(/task/iu);
    should(text).not.containEql('agenda add');
    should(text).not.match(/card/i);
  });

  it('should add the sub-ferret lines to the base prompt a lead gets alone', () => {
    // Assert
    should(leadInstruction('fy')).equal(AGENT_BASE_INSTRUCTION('fy'));
    should(SUB_FERRET_INSTRUCTION('fy').length).be.below(760);
  });

  it('should keep the agenda section out of a sub-ferret launch record, whatever FY_AGENDA says', () => {
    // Act
    const launched = launchInstructions('zz', {
      [SUB_FERRET_ENV]: '1',
      [AGENDA_ENV]: '1',
      [PACK_ENV]: '1',
    });

    // Assert
    should(launched.sections.map(section => section.id)).deepEqual([
      'tools',
      'settings',
      'sub-ferret',
      'browser',
      'pack',
    ]);
    should(launched.sections.find(section => section.id === 'sub-ferret')?.chars).equal(
      SUB_FERRET_INSTRUCTION('zz').length,
    );
  });

  it('should name the sub-ferret always-on sections in order, and none of them when the switch is off', () => {
    // Assert
    should(ALWAYS_ON_SECTIONS('zz', true).map(section => section.id)).deepEqual(['tools', 'settings', 'sub-ferret']);
    should(ALWAYS_ON_SECTIONS('zz', false)).deepEqual(ALWAYS_ON_SECTIONS('zz'));
    should(launchInstructions('zz', { [SUB_FERRET_ENV]: '0', [AGENDA_ENV]: '1' }).sections.map(s => s.id)).deepEqual([
      'tools',
      'settings',
      'browser',
      'agenda',
    ]);
  });
});

describe('the browser section follows FY_BROWSER_STEALTH', () => {
  it("should say today's words exactly while stealth is off, missing or anything but 1", () => {
    // Assert — the frozen words: a change here is a change to every ferret that has stealth off.
    should(BROWSER_INSTRUCTION.off).equal('Never solve captchas, spoof a browser or identity.');
    for (const env of [
      {} as Record<string, string>,
      { [BROWSER_STEALTH_ENV]: '0' },
      { [BROWSER_STEALTH_ENV]: 'yes' },
      { [BROWSER_STEALTH_ENV]: '' },
    ])
      should(launchInstructions('fy', env).sections.find(s => s.id === 'browser')).deepEqual({
        id: 'browser',
        chars: BROWSER_INSTRUCTION.off.length,
        digest: instructionDigest(BROWSER_INSTRUCTION.off),
      });
  });

  it('should say the new words, with a different digest, while stealth is 1, so a running ferret is marked outdated', () => {
    // Act
    const off = launchInstructions('fy', { [BROWSER_STEALTH_ENV]: '0' }).sections.find(s => s.id === 'browser');
    const on = launchInstructions('fy', { [BROWSER_STEALTH_ENV]: '1' }).sections.find(s => s.id === 'browser');

    // Assert
    should(on).deepEqual({
      id: 'browser',
      chars: BROWSER_INSTRUCTION.on.length,
      digest: instructionDigest(BROWSER_INSTRUCTION.on),
    });
    should(on?.digest).not.equal(off?.digest);
    // The always-on text did not move with the switch.
    should(launchInstructions('fy', {}).sections.filter(s => s.id !== 'browser')).deepEqual(
      launchInstructions('fy', { [BROWSER_STEALTH_ENV]: '1' }).sections.filter(s => s.id !== 'browser'),
    );
  });

  it('should keep "never create passkeys" and "never spend money unattended" always on, and "never solve" only while off', () => {
    should(AGENT_TOOLS_INSTRUCTION).containEql('Never create passkeys or spend money unattended.');
    should(AGENT_TOOLS_INSTRUCTION).not.containEql('solve captchas');
    should(BROWSER_INSTRUCTION.off).containEql('Never solve captchas');
    should(BROWSER_INSTRUCTION.off).containEql('spoof a browser or identity');
    should(BROWSER_INSTRUCTION.on).equal(
      "On the owner's identities the browser passes bot checks and solves token checks (Turnstile, reCAPTCHA, hCaptcha) itself. You may try a simple picture puzzle shown in the page yourself; never use outside tools or services to solve or bypass a check, and never change the browser's identity. If a check stays, ask the owner (browser_ask_owner).",
    );
    should(BROWSER_INSTRUCTION.on).not.containEql('never solve a captcha');
    should(BROWSER_INSTRUCTION.on).containEql('browser_ask_owner');
  });
});

describe('the words every injected prompt uses for a piece of work', () => {
  it('should say task, never the former word or the verb that carried it, in any prompt a ferret is given', () => {
    // Arrange
    const prompts = [
      AGENT_BASE_INSTRUCTION('fy'),
      SUB_FERRET_INSTRUCTION('fy'),
      HYPERMEDIA_INSTRUCTION('fy'),
      leadInstruction('fy'),
      ...FERRET_SECTIONS('fy').map(section => section.text),
    ];

    // Assert — a person reads "task" (the glossary word); an input form is "an input", never "an input task".
    for (const prompt of prompts) should(prompt).not.match(/\bcards?\b/i);
    should(AGENT_BASE_INSTRUCTION('fy')).containEql('types each value in an input');
    should(AGENT_BASE_INSTRUCTION('fy')).not.containEql('input task');
  });
});
