import { claudeRuntimesKit } from '../../../../claude-code/daemon/lib/runtimes-kit/index.ts';
import { codexRuntimesKit } from '../../../../codex/daemon/lib/runtimes-kit/index.ts';
import { describe, it } from 'bun:test';
import should from 'should';
import { type HostDocumentRead, type HostHarnessScan } from '../../../daemon/lib/account/import.ts';
import { mergeImport, planImport } from '../../../daemon/lib/account/import-plan.ts';

const IMPORT_KITS = new Map([
  ['claude', claudeRuntimesKit],
  ['codex', codexRuntimesKit],
] as const);

const FAKE_KEY = 'sk-placeholder-not-a-real-key-0000';
const digest = (text: string): string => String(Bun.hash(text));
const text = (source: string, body: string): HostDocumentRead => ({
  kind: 'text',
  source,
  text: body,
  bytes: body.length,
});
const absent = (source: string): HostDocumentRead => ({ kind: 'absent', source });

const claude = (settings: object): HostHarnessScan => ({
  harness: 'claude',
  command: '/bin/claude',
  login: { state: 'signed-in', email: 'person@example.test' },
  instructions: absent('/h/.claude/CLAUDE.md'),
  settings: text('/h/.claude/settings.json', JSON.stringify(settings)),
  mcp: absent('/h/.claude.json'),
  skills: [],
  missingCommands: [],
  problems: [],
});

const SETTINGS = {
  env: {
    ANTHROPIC_API_KEY: FAKE_KEY,
    ANTHROPIC_BASE_URL: 'https://gateway.example.test',
    GITHUB_TOKEN: 'ghp_placeholder000000000000000000',
    CLAUDE_CONFIG_DIR: '/else',
    PASSED_ON: '${secret:SOMEONES_KEY}',
  },
};

/** The clues Logins hands an import, as its presets declare them. */
const PROVIDERS = [
  {
    id: 'amazon-bedrock',
    label: 'Amazon Bedrock (AWS profile)',
    detect: { hosts: [], variables: ['CLAUDE_CODE_USE_BEDROCK', 'AWS_PROFILE'], keyPrefixes: [] },
  },
];
const BEDROCK = { env: { CLAUDE_CODE_USE_BEDROCK: '1', AWS_PROFILE: 'acme' } };
const signedOut = (settings: object): HostHarnessScan => ({ ...claude(settings), login: { state: 'not-signed-in' } });

describe('planImport — a Claude Code that runs on a provider', () => {
  const options = { kits: IMPORT_KITS, digest, providers: PROVIDERS };

  it('should make one login of variables, named after the provider, whether the terminal is signed in or not', () => {
    for (const scan of [claude(BEDROCK), signedOut(BEDROCK)]) {
      const plan = planImport([scan], options);
      should(plan.credentials).eql({
        'claude-amazon-bedrock': {
          harness: 'claude',
          store: 'environment',
          label: 'Amazon Bedrock · acme',
          env: { CLAUDE_CODE_USE_BEDROCK: '1', AWS_PROFILE: 'acme' },
        },
      });
      should(plan.loginEnvs[0]).match({ login: 'claude-amazon-bedrock', takenOver: { preset: 'amazon-bedrock' } });
      should(Object.values(plan.runtimes).map(runtime => runtime.credential)).eql(['claude-amazon-bedrock']);
      should(plan.preview.harnesses[0]?.runsOn).eql({
        preset: 'amazon-bedrock',
        name: 'Amazon Bedrock',
        detail: 'profile acme',
      });
      should(plan.notes.map(note => note.text)).containEql(
        'Claude Code runs on Amazon Bedrock, so it needs no sign-in of its own.',
      );
    }
  });

  it('should name an own gateway by its host, give it no preset, and say a key is still missing', () => {
    const settings = { env: { ANTHROPIC_BASE_URL: 'https://gateway.example.test' } };
    const plan = planImport([signedOut({ ...settings, apiKeyHelper: '/bin/print-key' })], options);
    should(plan.credentials).eql({
      'claude-gateway': {
        harness: 'claude',
        store: 'environment',
        label: 'gateway.example.test',
        env: { ANTHROPIC_BASE_URL: 'https://gateway.example.test' },
      },
    });
    should(plan.loginEnvs[0]?.takenOver).eql({});
    should(plan.notes.map(note => note.text).join('\n')).match(/Its key comes from a command.*add the key/u);
    const none = planImport([signedOut(settings)], options);
    should(none.notes.map(note => note.text).join('\n')).match(/No key for it was found/u);
  });

  it('should keep the terminal’s sign-in where that is what an address without a key is sent', () => {
    const plan = planImport([claude({ env: { ANTHROPIC_BASE_URL: 'https://gateway.example.test' } })], options);
    should(plan.credentials['claude-you']?.store).equal('host');
    should(plan.preview.harnesses[0]).not.have.property('runsOn');
  });

  it('should take over nothing when the person left the variables out', () => {
    const plan = planImport([claude(BEDROCK)], { ...options, skip: ['claude-code:env'] });
    should(plan.credentials['claude-you']?.store).equal('host');
    should(plan.preview.harnesses[0]).not.have.property('runsOn');
  });

  it('should make no second login on Import again, and leave off a name another login has', () => {
    const first = planImport([claude(BEDROCK)], options);
    const again = planImport([claude(BEDROCK)], {
      ...options,
      existing: mergeImport(undefined, first),
      record: first.record,
    });
    should(again.credentials).eql({});
    should(again.loginEnvs).eql([]);
    const taken = planImport([claude(BEDROCK)], {
      ...options,
      existing: mergeImport(undefined, { ...first, runtimes: {} }),
    });
    should(Object.keys(taken.credentials)).eql(['claude-amazon-bedrock-2']);
    should(taken.credentials['claude-amazon-bedrock-2']).not.have.property('label');
  });

  it('should create it with where it goes alone: no key, nothing that points at a secret, nothing else of the person’s', () => {
    const plan = planImport(
      [
        claude({
          env: {
            CLAUDE_CODE_USE_BEDROCK: '1',
            AWS_PROFILE: '${secret:SOMEONES_PROFILE}',
            AWS_BEARER_TOKEN_BEDROCK: FAKE_KEY,
            NOTE: 'mine',
          },
        }),
      ],
      options,
    );
    should(plan.credentials['claude-amazon-bedrock']?.env).eql({ CLAUDE_CODE_USE_BEDROCK: '1' });
    should(plan.loginEnvs[0]?.plain.map(variable => variable.name)).containEql('NOTE');
  });

  it('should create one that is nothing but a key with the reference to the key it files', () => {
    const maker = { id: 'anthropic-api-key', label: 'Anthropic API key', detect: PROVIDERS[0]!.detect };
    const plan = planImport([signedOut({ env: { ANTHROPIC_API_KEY: FAKE_KEY } })], { ...options, providers: [maker] });
    should(plan.credentials).eql({
      'claude-anthropic-api-key': {
        harness: 'claude',
        store: 'environment',
        label: 'Anthropic · your API key',
        env: { ANTHROPIC_API_KEY: '${secret:ANTHROPIC_API_KEY}' },
      },
    });
    should(JSON.stringify(plan.credentials)).not.containEql(FAKE_KEY);
  });

  it('should take the tool’s own key, whatever key stands before it', () => {
    const maker = {
      id: 'anthropic-api-key',
      label: 'Anthropic API key',
      detect: { hosts: [], variables: [], keyPrefixes: [] },
    };
    const env = { MY_TOKEN: 'sk-placeholder-another-one-1111', ANTHROPIC_API_KEY: FAKE_KEY };
    const plan = planImport([signedOut({ env })], { ...options, providers: [maker] });
    should(plan.credentials['claude-anthropic-api-key']?.env).eql({ ANTHROPIC_API_KEY: '${secret:ANTHROPIC_API_KEY}' });
  });

  it('should leave the login the terminal’s, and say so, where Logins would take none of what is there', () => {
    const maker = {
      id: 'anthropic-api-key',
      label: 'Anthropic API key',
      detect: { hosts: [], variables: [], keyPrefixes: [] },
    };
    const cases: readonly (readonly [Record<string, string>, string])[] = [
      [{ ANTHROPIC_BASE_URL: 'https://me:hunter2@gate.example.test', ANTHROPIC_API_KEY: FAKE_KEY }, 'your own gateway'],
      [
        { ANTHROPIC_BASE_URL: `https://gate.example.test/?key=${FAKE_KEY}`, ANTHROPIC_API_KEY: FAKE_KEY },
        'your own gateway',
      ],
      [{ ANTHROPIC_API_KEY: 'dummy' }, 'Anthropic'],
    ];
    for (const [env, where] of cases) {
      const plan = planImport([claude({ env, theme: 'dark' })], { ...options, providers: [maker] });
      should(Object.keys(plan.credentials)).eql(['claude-you']);
      should(plan.credentials['claude-you']?.store).equal('host');
      should(plan.preview.harnesses[0]).not.have.property('runsOn');
      should(plan.loginEnvs[0]).not.have.property('takenOver');
      // The rest of the setup comes over, and one line says what did not.
      should(Object.keys(plan.components.settings ?? {})).have.length(1);
      const said = plan.preview.notes.map(note => note.text).filter(text => text.startsWith('Not brought over: Where'));
      should(said).eql([
        `Not brought over: Where your Claude Code runs (${where}). Its address or its key is not one that a login can hold, so nothing of it was taken over. To use it here, add it in Settings, Logins.`,
      ]);
    }
  });
});

describe('planImport — the harness env for the login (r9 A8)', () => {
  it('should hand the env over as host text and as the names of the keys it files, for the login the apply selected', () => {
    const plan = planImport([claude(SETTINGS)], { kits: IMPORT_KITS, digest, tickedEnv: ['GITHUB_TOKEN'] });
    should(plan.loginEnvs).have.length(1);
    const env = plan.loginEnvs[0];
    should(env?.harness).equal('claude');
    should(env?.login).equal('claude-gateway');
    should(env?.plain.map(variable => variable.name)).eql(['ANTHROPIC_BASE_URL', 'PASSED_ON']);
    should(env?.minted).eql([
      { name: 'ANTHROPIC_API_KEY', secretName: 'ANTHROPIC_API_KEY' },
      { name: 'GITHUB_TOKEN', secretName: 'GITHUB_TOKEN' },
    ]);
    // The login is the credential the plan creates, and a minted key is one the plan files.
    should(Object.keys(plan.credentials)).containEql('claude-gateway');
    const filed = plan.secrets.map(secret => secret.name);
    for (const minted of env?.minted ?? []) should(filed).containEql(minted.secretName);
  });

  it('should file no key and bind nothing for a GitHub token that is not ticked, and still list its name for the scan', () => {
    for (const plan of [
      planImport([claude(SETTINGS)], { kits: IMPORT_KITS, digest }),
      planImport([claude(SETTINGS)], { kits: IMPORT_KITS, digest, tickedEnv: [] }),
    ]) {
      should(plan.secrets.map(secret => secret.name)).eql(['ANTHROPIC_API_KEY']);
      should(plan.loginEnvs[0]?.minted.map(entry => entry.name)).eql(['ANTHROPIC_API_KEY']);
      should(JSON.stringify(plan.components)).not.containEql('GITHUB_TOKEN');
      should(plan.preview.harnesses[0]?.secretKeys).containEql('env.GITHUB_TOKEN');
    }
  });

  it('should file and bind a GitHub token that is ticked, and no other that is not', () => {
    const plan = planImport([claude(SETTINGS)], { kits: IMPORT_KITS, digest, tickedEnv: ['GITHUB_TOKEN'] });
    should(plan.secrets.map(secret => secret.name).sort()).eql(['ANTHROPIC_API_KEY', 'GITHUB_TOKEN']);
    should(plan.loginEnvs[0]?.minted.map(entry => entry.name)).containEql('GITHUB_TOKEN');
    // Another token name, unticked, stays out.
    const other = planImport(
      [claude({ env: { GH_TOKEN: 'ghp_placeholder000000000000000000', GITHUB_TOKEN: FAKE_KEY } })],
      { kits: IMPORT_KITS, digest, tickedEnv: ['GITHUB_TOKEN'] },
    );
    should(other.secrets.map(secret => secret.name)).eql(['GITHUB_TOKEN']);
  });

  it('should not repeat a variable name that is shaped like a key in the scan or a warning', () => {
    const keyed = 'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
    const plan = planImport([claude({ env: { [keyed]: FAKE_KEY, CLAUDE_CONFIG_DIR: '/else' } })], {
      kits: IMPORT_KITS,
      digest,
    });
    const spoken = JSON.stringify([plan.preview, plan.notes, plan.secrets.map(secret => secret.from)]);
    should(spoken.includes(keyed)).be.false();
    should(plan.preview.harnesses[0]?.secretKeys).eql([]);
    should(plan.preview.harnesses[0]?.problems.join(' ')).containEql('env.(a variable whose name looks like a key)');
  });

  it('should derive no Vault name from a variable name shaped like a key', () => {
    const keyed = 'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
    const plan = planImport([claude({ env: { [keyed]: FAKE_KEY, ANTHROPIC_API_KEY: FAKE_KEY } })], {
      kits: IMPORT_KITS,
      digest,
    });
    should(plan.secrets.map(secret => secret.name)).eql(['ANTHROPIC_API_KEY']);
    should(plan.loginEnvs[0]?.minted.map(entry => entry.name)).eql(['ANTHROPIC_API_KEY']);
    should(JSON.stringify(plan).includes(keyed)).be.false();
    should(JSON.stringify(plan).includes(keyed.toUpperCase())).be.false();
  });

  it('should bring in no env when the person left the env item out', () => {
    const plan = planImport([claude(SETTINGS)], { kits: IMPORT_KITS, digest, skip: ['claude-code:env'] });
    should(plan.loginEnvs).eql([]);
  });

  it('should not repeat the env on Import again, so a second run files no second key', () => {
    const scans = [claude(SETTINGS)];
    const first = planImport(scans, { kits: IMPORT_KITS, digest });
    const existing = mergeImport(undefined, first);
    const again = planImport(scans, {
      kits: IMPORT_KITS,
      digest,
      existing,
      record: first.record,
      existingSecrets: ['ANTHROPIC_API_KEY'],
    });
    should(again.loginEnvs).eql([]);
    should(again.secrets.map(secret => secret.name)).not.containEql('ANTHROPIC_API_KEY_2');
  });
});
