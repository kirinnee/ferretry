/**
 * `LoginsApi.environmentTemplates`: what Runtimes reads of an environment login to build a runtime's home. Plain values
 * and `${secret:NAME}` references as written, from the version IN EFFECT of a login file (a broken file's last good one, the
 * tighter one while an edit waits for the owner); a variable of it that looks like a raw secret yields names only. No secret
 * value and no document text is reachable through it.
 */
import { describe, expect, it } from 'bun:test';
import { type EnvironmentLoginTemplate, EnvironmentLoginTemplateSchema, type LoginFile } from '../../contract/index.ts';
import { environmentTemplates } from '../../daemon/lib/profile-templates.ts';

const RAW = 'sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

const environmentLogin = (env: Record<string, string>, extra: Partial<LoginFile> = {}): LoginFile =>
  ({ harness: 'claude-code', store: 'environment', env, budget: { daily: { hardLimit: 5 } }, ...extra }) as LoginFile;

const valid = () => 'valid' as const;

describe('the environment login templates', () => {
  it('gives plain values and ${secret:NAME} references as written, and nothing else of the file', () => {
    const files = new Map<string, LoginFile>([
      [
        'glm',
        environmentLogin(
          { ANTHROPIC_BASE_URL: 'https://api.example.test', ANTHROPIC_AUTH_TOKEN: '${secret:GLM_KEY}' },
          { label: 'GLM work', preset: 'glm' },
        ),
      ],
    ]);

    const [template] = environmentTemplates(files, valid);

    expect(template).toEqual({
      kind: 'templates',
      id: 'glm',
      harness: 'claude-code',
      env: { ANTHROPIC_BASE_URL: 'https://api.example.test', ANTHROPIC_AUTH_TOKEN: '${secret:GLM_KEY}' },
      preset: 'glm',
    });
    // Not its budget, not its label.
    expect(JSON.stringify(template)).not.toContain('hardLimit');
    expect(JSON.stringify(template)).not.toContain('GLM work');
  });

  it('leaves a login that is not an environment login out', () => {
    const files = new Map<string, LoginFile>([
      ['host-claude', { harness: 'claude-code', store: 'host' } as LoginFile],
      ['own', { harness: 'claude-code', store: 'ferretry' } as LoginFile],
    ]);

    expect(environmentTemplates(files, valid)).toEqual([]);
  });

  it.each(['invalid', 'held'] as const)(
    'a login whose file is %s still gives the version in effect: one bad file never takes a launch away',
    state => {
      const files = new Map<string, LoginFile>([
        [
          'glm',
          environmentLogin({ ANTHROPIC_BASE_URL: 'https://private.example.test/PLAIN_VALUE', TOKEN: '${secret:K}' }),
        ],
      ]);

      const [template] = environmentTemplates(files, () => state);

      expect(template).toEqual({
        kind: 'templates',
        id: 'glm',
        harness: 'claude-code',
        env: { ANTHROPIC_BASE_URL: 'https://private.example.test/PLAIN_VALUE', TOKEN: '${secret:K}' },
      });
    },
  );

  it.each(['valid', 'invalid', 'held', 'absent'] as const)(
    'a login with a raw secret in the version in effect (file %s) yields its NAME and variable NAMES only, never a value',
    state => {
      const files = new Map<string, LoginFile>([
        [
          'glm',
          environmentLogin({
            ANTHROPIC_BASE_URL: 'https://private.example.test/PLAIN_VALUE',
            TOKEN: '${secret:K}',
            RAW,
          }),
        ],
      ]);

      const [template] = environmentTemplates(files, () => state);

      expect(template).toEqual({
        kind: 'withheld',
        id: 'glm',
        harness: 'claude-code',
        variables: ['ANTHROPIC_BASE_URL', 'RAW', 'TOKEN'],
      });
      expect(JSON.stringify(template)).not.toContain(RAW);
      expect(JSON.stringify(template)).not.toContain('PLAIN_VALUE');
      expect(JSON.stringify(template)).not.toContain('private.example.test');
      expect(JSON.stringify(template)).not.toContain('${secret');
    },
  );

  it('a login whose file was taken away keeps its templates while the removal waits for the owner, and gives nothing after the yes', () => {
    const gone = environmentLogin({ REGION: 'here' });
    // While it waits the kernel says `held` and the last version stays in the map; with the yes the login leaves the map.
    expect(environmentTemplates(new Map([['gone', gone]]), () => 'held')).toMatchObject([
      { kind: 'templates', id: 'gone', env: { REGION: 'here' } },
    ]);
    expect(environmentTemplates(new Map(), () => 'absent')).toEqual([]);
  });

  it('a login whose file is absent is never given, whatever the map holds', () => {
    const files = new Map<string, LoginFile>([['glm', environmentLogin({ A: 'one' })]]);

    expect(environmentTemplates(files, () => 'absent')[0]?.kind).toBe('withheld');
  });

  it('a variable that holds something that looks like a raw secret withholds the whole login: the value is unreachable', () => {
    const files = new Map<string, LoginFile>([
      ['glm', environmentLogin({ ANTHROPIC_BASE_URL: 'https://api.example.test', ANTHROPIC_AUTH_TOKEN: RAW })],
    ]);

    const [template] = environmentTemplates(files, valid);

    expect(template?.kind).toBe('withheld');
    expect(JSON.stringify(template)).not.toContain(RAW);
    expect(JSON.stringify(template)).not.toContain('api.example.test');
  });

  it('a raw secret hidden in one half of a halved login withholds the login too', () => {
    const files = new Map<string, LoginFile>([
      [
        'both',
        environmentLogin({}, {
          claude: { env: { X: 'ok' } },
          codex: { env: { OPENAI_API_KEY: RAW } },
        } as Partial<LoginFile>),
      ],
    ]);

    const [template] = environmentTemplates(files, valid);

    expect(template?.kind).toBe('withheld');
    expect(JSON.stringify(template)).not.toContain(RAW);
  });

  it('the wire schema has no field a secret value could travel in: a withheld row refuses an env or a value', () => {
    const row = { kind: 'withheld', id: 'glm', harness: 'claude-code', variables: ['A'] };

    expect(EnvironmentLoginTemplateSchema.safeParse(row).success).toBe(true);
    expect(EnvironmentLoginTemplateSchema.safeParse({ ...row, env: { A: RAW } }).success).toBe(false);
    expect(EnvironmentLoginTemplateSchema.safeParse({ ...row, value: RAW }).success).toBe(false);
  });

  it('is read live: the next call gives what the files now are', () => {
    const held = new Map<string, LoginFile>([['glm', environmentLogin({ A: 'one' })]]);

    const first = environmentTemplates(held, valid);
    held.set('glm', environmentLogin({ A: 'two' }));
    const second = environmentTemplates(held, valid);

    expect(JSON.stringify(first)).toContain('one');
    expect(JSON.stringify(second)).toContain('two');
    expect(JSON.stringify(second)).not.toContain('one');
  });
});

describe('the copilot half in the projection', () => {
  const COPILOT = {
    COPILOT_PROVIDER_BASE_URL: 'https://llm.example.test/v1',
    COPILOT_PROVIDER_API_KEY: '${secret:ZAI_API_KEY}',
    COPILOT_MODEL: 'acme/model',
  };

  it('carries the half of a custom login and of a preset login as written, so Copilot can read its model', () => {
    const files = new Map<string, LoginFile>([
      ['custom', environmentLogin({}, { copilot: { env: COPILOT } } as Partial<LoginFile>)],
      [
        'zai',
        environmentLogin({ ANTHROPIC_BASE_URL: 'https://api.z.ai' }, {
          preset: 'zai-glm',
          copilot: { env: COPILOT },
        } as Partial<LoginFile>),
      ],
    ]);
    const [custom, zai] = environmentTemplates(files, valid) as [EnvironmentLoginTemplate, EnvironmentLoginTemplate];
    expect(custom).toMatchObject({ kind: 'templates', id: 'custom', copilot: { env: COPILOT } });
    expect(zai).toMatchObject({ kind: 'templates', id: 'zai', preset: 'zai-glm', copilot: { env: COPILOT } });
    expect(EnvironmentLoginTemplateSchema.parse(custom)).toEqual(custom);
  });

  it('withholds a login whose copilot half holds a raw secret, naming the half’s variables and no value', () => {
    const files = new Map<string, LoginFile>([
      [
        'raw',
        environmentLogin({}, {
          copilot: { env: { COPILOT_PROVIDER_API_KEY: RAW, COPILOT_MODEL: 'm' } },
        } as Partial<LoginFile>),
      ],
    ]);
    const [template] = environmentTemplates(files, valid);
    expect(template).toEqual({
      kind: 'withheld',
      id: 'raw',
      harness: 'claude-code',
      variables: ['COPILOT_MODEL', 'COPILOT_PROVIDER_API_KEY'],
    });
    expect(JSON.stringify(template)).not.toContain(RAW);
  });
});

describe('the opencode half in the projection', () => {
  const OPENCODE = { ZHIPU_API_KEY: '${secret:ZAI_API_KEY}' };

  it('carries the half of a preset login as written, so OpenCode can read its provider and models', () => {
    const files = new Map<string, LoginFile>([
      [
        'zai',
        environmentLogin({ ANTHROPIC_BASE_URL: 'https://api.z.ai' }, {
          preset: 'zai-glm',
          opencode: { env: OPENCODE },
        } as Partial<LoginFile>),
      ],
    ]);
    const [zai] = environmentTemplates(files, valid) as [EnvironmentLoginTemplate];
    expect(zai).toMatchObject({ kind: 'templates', id: 'zai', preset: 'zai-glm', opencode: { env: OPENCODE } });
    expect(EnvironmentLoginTemplateSchema.parse(zai)).toEqual(zai);
  });

  it('withholds a login whose opencode half holds a raw secret, naming the half’s variables and no value', () => {
    const files = new Map<string, LoginFile>([
      ['raw', environmentLogin({}, { opencode: { env: { ZHIPU_API_KEY: RAW } } } as Partial<LoginFile>)],
    ]);
    const [template] = environmentTemplates(files, valid);
    expect(template).toEqual({ kind: 'withheld', id: 'raw', harness: 'claude-code', variables: ['ZHIPU_API_KEY'] });
    expect(JSON.stringify(template)).not.toContain(RAW);
  });
});
