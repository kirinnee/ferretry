import { describe, it } from 'bun:test';
import { builtInPresets } from '../../../daemon/lib/presets/catalog.ts';
import { CredentialSchema } from '../../support/credential.ts';
import { LoginEnvironmentSchema } from '../../../contract/index.ts';
import should from 'should';
import { credentialEnvironmentView } from '../../../daemon/lib/provider-probe/environment-view.ts';

const PRESETS = builtInPresets();
const login = (input: Record<string, unknown>) => CredentialSchema.parse({ store: 'environment', ...input });

describe('credentialEnvironmentView', () => {
  it('should show plain values, secrets by NAME with set ✓, and what is still needed', () => {
    // Act
    const actual = LoginEnvironmentSchema.parse(
      credentialEnvironmentView(
        login({
          harness: 'claude',
          preset: 'zai-glm',
          env: {
            ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
            ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY}',
            EXTRA: 'Bearer ${secret:ZAI_API_KEY} ${secret:OTHER}',
          },
        }),
        PRESETS,
        new Set(['ZAI_API_KEY']),
      ),
    );

    // Assert
    should(actual.preset).deepEqual({
      id: 'zai-glm',
      label: 'GLM / Z.ai',
      docs: 'https://docs.z.ai/devpack/tool/claude',
    });
    should(actual.variables).deepEqual([
      { name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', secrets: ['ZAI_API_KEY'], set: true },
      { name: 'ANTHROPIC_BASE_URL', kind: 'plain', value: 'https://api.z.ai/api/anthropic' },
      { name: 'EXTRA', kind: 'secret', secrets: ['ZAI_API_KEY', 'OTHER'], set: false },
    ]);
    should(actual.missingSecrets).deepEqual(['OTHER']);
    should(actual.quotaSource).equal('zai-coding-plan');
    should(actual.test).containDeep({ available: true, spends: 'nothing' });
  });

  it('should say in one sentence which tool gets no key from it, and nothing when every tool does', () => {
    const at = (address: string) =>
      credentialEnvironmentView(
        login({
          harness: 'claude',
          preset: 'deepseek',
          claude: { env: { ANTHROPIC_BASE_URL: address, ANTHROPIC_AUTH_TOKEN: '${secret:DEEPSEEK_API_KEY}' } },
          codex: {
            env: { DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY}' },
            codexProvider: { id: 'deepseek', baseUrl: 'https://api.deepseek.com/', keyVariable: 'DEEPSEEK_API_KEY' },
          },
        }),
        PRESETS,
        new Set(['DEEPSEEK_API_KEY']),
      );
    const moved = LoginEnvironmentSchema.parse(at('https://gateway.example.com'));
    should(moved.resting).deepEqual([
      "Codex uses DeepSeek's own address, this login uses another one, so it gets no key. To use it there too, give its part a key of its own.",
    ]);
    should(moved.restingParts).deepEqual([
      {
        half: 'codex',
        tool: 'Codex',
        maker: 'DeepSeek',
        keys: ['DEEPSEEK_API_KEY'],
        place: 'api.deepseek.com',
        sentence:
          "Codex uses DeepSeek's own address, this login uses another one, so it gets no key. To use it there too, give its part a key of its own.",
      },
    ]);
    should(at('https://api.deepseek.com/anthropic')).not.have.property('resting');
  });

  it('should hide a value that looks like a key, and claim nothing when the store cannot be listed', () => {
    // Act
    const actual = credentialEnvironmentView(
      CredentialSchema.parseOnDisk({
        store: 'environment',
        harness: 'claude',
        env: { ANTHROPIC_API_KEY: 'sk-ant-api03-abcdefghijklmnop', T: '${secret:T}' },
      }),
      PRESETS,
      undefined,
    );

    // Assert
    should(actual.variables).deepEqual([
      { name: 'ANTHROPIC_API_KEY', kind: 'hidden' },
      { name: 'T', kind: 'secret', secrets: ['T'], set: false },
    ]);
    should(actual.missingSecrets).deepEqual([]);
    should(actual.quotaSource).equal('transcript-pricing');
    should(actual.test).match({ available: false, reason: /Can’t test this one/u });
  });

  it('should say a cloud reference in words, and name a Codex provider', () => {
    // Act
    const bedrock = credentialEnvironmentView(
      login({
        harness: 'claude',
        preset: 'amazon-bedrock',
        env: { CLAUDE_CODE_USE_BEDROCK: '1' },
        cloudCredential: 'aws-profile:acme',
      }),
      PRESETS,
      new Set(),
    );
    const azure = credentialEnvironmentView(
      login({ harness: 'claude', preset: 'microsoft-foundry-azure-cli', cloudCredential: 'azure-cli' }),
      PRESETS,
      new Set(),
    );
    const kimi = credentialEnvironmentView(
      login({
        harness: 'codex',
        preset: 'kimi',
        env: { KIMI_API_KEY: '${secret:MOONSHOT_API_KEY}' },
        codexProvider: { id: 'kimi', name: 'Kimi', baseUrl: 'https://api.moonshot.ai/v1', keyVariable: 'KIMI_API_KEY' },
      }),
      PRESETS,
      new Set(['MOONSHOT_API_KEY']),
    );
    const ollama = credentialEnvironmentView(
      login({ harness: 'codex', codexProvider: { id: 'ollama' } }),
      PRESETS,
      new Set(),
    );

    // Assert
    should(bedrock.cloudCredential).deepEqual({
      reference: 'aws-profile:acme',
      kind: 'aws-profile',
      sentence: 'Uses your AWS profile acme on this machine. It is named here, never copied.',
      variable: 'AWS_PROFILE',
    });
    should(bedrock.test).containDeep({ available: false });
    should(azure.cloudCredential).not.have.property('variable');
    should(kimi.codexProvider).deepEqual({ id: 'kimi', name: 'Kimi', baseUrl: 'https://api.moonshot.ai/v1' });
    should(ollama.codexProvider).deepEqual({ id: 'ollama', name: 'ollama' });
  });

  it('should say when the preset a login names is gone, and when the Test is missing a value', () => {
    // Act
    const gone = credentialEnvironmentView(
      login({ harness: 'claude', preset: 'vanished', env: { A: '1' } }),
      PRESETS,
      new Set(),
    );
    const unfilled = credentialEnvironmentView(
      login({ harness: 'claude', preset: 'custom-gateway', env: { ANTHROPIC_AUTH_TOKEN: '${secret:K}' } }),
      PRESETS,
      new Set(),
    );

    // Assert
    should(gone.missingPreset).equal('vanished');
    should(gone.test).match({ available: false, reason: /Preset vanished is not on this machine/u });
    should(unfilled.test).deepEqual({ available: false, reason: 'Fill in ANTHROPIC_BASE_URL first, then Test.' });
  });
});

describe('credentialEnvironmentView of a login that drives both CLIs', () => {
  it('should list shared variables untagged and each half’s own under its half, with its Codex provider and Test', () => {
    // Act
    const actual = LoginEnvironmentSchema.parse(
      credentialEnvironmentView(
        login({
          harness: 'claude',
          preset: 'deepseek',
          env: { API_TIMEOUT_MS: '600000' },
          claude: {
            env: {
              ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
              ANTHROPIC_AUTH_TOKEN: '${secret:DEEPSEEK_API_KEY}',
            },
          },
          codex: {
            env: { DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY}' },
            codexProvider: {
              id: 'deepseek',
              name: 'DeepSeek',
              baseUrl: 'https://api.deepseek.com/',
              keyVariable: 'DEEPSEEK_API_KEY',
            },
          },
        }),
        PRESETS,
        new Set(),
      ),
    );

    // Assert
    should(actual.variables).deepEqual([
      { name: 'API_TIMEOUT_MS', kind: 'plain', value: '600000' },
      {
        name: 'ANTHROPIC_AUTH_TOKEN',
        kind: 'secret',
        secrets: ['DEEPSEEK_API_KEY'],
        set: false,
        harness: 'claude-code',
      },
      {
        name: 'ANTHROPIC_BASE_URL',
        kind: 'plain',
        value: 'https://api.deepseek.com/anthropic',
        harness: 'claude-code',
      },
      { name: 'DEEPSEEK_API_KEY', kind: 'secret', secrets: ['DEEPSEEK_API_KEY'], set: false, harness: 'codex' },
    ]);
    should(actual.missingSecrets).deepEqual(['DEEPSEEK_API_KEY']);
    should(actual.codexProvider).deepEqual({ id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/' });
    should(actual.test).deepEqual({
      available: true,
      spends: 'nothing',
      note: 'Lists the models the key can use. Spends nothing.',
    });
  });

  it('should hide a raw-looking value in a half, tagged with its half', () => {
    // Act
    const actual = credentialEnvironmentView(
      {
        harness: 'claude',
        store: 'environment',
        claude: { env: { ANTHROPIC_AUTH_TOKEN: 'sk-ant-api03-abcdefghijklmnopqrstu' } },
        codex: { env: {}, codexProvider: { id: 'ollama' } },
      },
      PRESETS,
      new Set(),
    );

    // Assert
    should(actual.variables).deepEqual([{ name: 'ANTHROPIC_AUTH_TOKEN', kind: 'hidden', harness: 'claude-code' }]);
  });
});

// masking-walk: one planted fake value through this place (the same walk as the runtimes plugin's masking-walk test).
describe('credentialEnvironmentView applies the settings masking rule', () => {
  it('hides a key-like run and a sealed field value, and shows a plain value', () => {
    // Act
    const actual = credentialEnvironmentView(
      login({
        harness: 'claude',
        env: { LABEL: 'Zq8Xv3Lm9Pw2Rt7Yb4Nc6Hd1Jf5Kg0Sa', IV: 'QUJDREVGR0hJSktMTU5P', MODEL: 'claude-opus-5-5' },
      }),
      PRESETS,
      new Set(),
    );

    // Assert
    should(JSON.stringify(actual)).not.containEql('Zq8Xv3Lm9Pw2Rt7Yb4Nc6Hd1Jf5Kg0Sa');
    should(JSON.stringify(actual)).not.containEql('QUJDREVGR0hJSktMTU5P');
    should(JSON.stringify(actual)).containEql('claude-opus-5-5');
  });
});

// masking-walk: the names a display hides by their END (the wider name rule the old logins view had) and a private key header.
describe('credentialEnvironmentView hides what the old logins rule hid', () => {
  it('hides a value under a name that ends in a credential word, and a private key header under a plain name', () => {
    // Act
    const actual = credentialEnvironmentView(
      CredentialSchema.parseOnDisk({
        store: 'environment',
        harness: 'claude',
        env: {
          DBPASSWORD: '84719302',
          SIGNING_KEY: '84719302',
          AZURE_OPENAI_KEY: '/made-up-pass',
          NOTE: '-----BEGIN PRIVATE KEY-----',
          MODE: 'plan',
        },
      }),
      PRESETS,
      new Set(),
    );

    // Assert
    const text = JSON.stringify(actual);
    for (const raw of ['84719302', '/made-up-pass', 'BEGIN PRIVATE KEY']) should(text).not.containEql(raw);
    should(text).containEql('plan');
  });
});

// masking-walk: a credential word glued in ANY part of a name hides a short value; PORTKEY is a stated false alarm.
describe('credentialEnvironmentView reads a credential word glued in any part of a name', () => {
  it('hides DBPASSWORD_OLD, MYTOKEN_2, GATEWAYTOKEN_VALUE and PORTKEY, and shows a plain name', () => {
    // Act
    const actual = credentialEnvironmentView(
      login({
        harness: 'claude',
        env: {
          DBPASSWORD_OLD: '84719302',
          MYTOKEN_2: '84719302',
          GATEWAYTOKEN_VALUE: '84719302',
          PORTKEY: '84719302',
          MODE: 'plan',
        },
      }),
      PRESETS,
      new Set(),
    );

    // Assert
    should(JSON.stringify(actual)).not.containEql('84719302');
    should(JSON.stringify(actual)).containEql('plan');
  });
});

// masking-walk: the names the old logins rule hid by a glued credential word in ANY part, and a short token behind a dollar sign.
describe('credentialEnvironmentView keeps every name the old logins rule hid hidden', () => {
  it('hides each of them', () => {
    // Arrange
    const names = [
      'DBPASSWORD_PROD',
      'GATEWAYTOKEN_PROD',
      'MYAPIKEY_2',
      'PGPASSWORD_FILE',
      'APITOKENS_LIST',
      'DBSECRET_V2',
      'OPENAI_APIKEYS_ALL',
    ];

    // Act
    const actual = credentialEnvironmentView(
      login({
        harness: 'claude',
        env: { ...Object.fromEntries(names.map(name => [name, '84719302'])), SHORT: '$sk_live_ab', MODE: 'plan' },
      }),
      PRESETS,
      new Set(),
    );

    // Assert
    should(JSON.stringify(actual)).not.containEql('84719302');
    should(JSON.stringify(actual)).not.containEql('sk_live_ab');
    should(JSON.stringify(actual)).containEql('plan');
  });
});

// masking-walk: a name that ends in a separator is read by its last non-empty part; a token glued behind a dollar sign and letters.
describe('credentialEnvironmentView reads a trailing separator and a glued token form', () => {
  it('hides OPENAI_KEY_ and a dollar sign followed by letters and a token', () => {
    // Arrange
    const env = {
      OPENAI_KEY_: '84719302',
      ANTHROPIC_KEYS__: '84719302',
      GLUED: '$abcghp_0123456789',
      GLUED_TWO: '$Bearerghp_0123456789abcd',
      GLUED_THREE: '$abc_ghp_0123456789',
      GLUED_FOUR: '$a1ghp_0123456789',
      MODE: 'plan',
    };

    // Act
    const actual = credentialEnvironmentView(
      CredentialSchema.parseOnDisk({ store: 'environment', harness: 'claude', env }),
      PRESETS,
      new Set(),
    );

    // Assert
    should(JSON.stringify(actual)).not.containEql('84719302');
    should(JSON.stringify(actual)).not.containEql('ghp_0123');
    should(JSON.stringify(actual)).containEql('plan');
  });
});
