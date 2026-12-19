import { definePort } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { Logins, type LoginKind } from '@ferretry/core-ferrets/contract';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { expect, test } from 'bun:test';
import { LoginsPort, type LoginFile } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { builtInPresets } from '../../daemon/lib/presets/catalog.ts';
import { credentialFromPreset } from '../../daemon/lib/presets/login.ts';
import { harnessKey } from '../../daemon/lib/shared/harness.ts';
import { ambiguousLoginSentence } from '../../daemon/lib/shared/halves.ts';
import { emptyVault } from '../support/fake-vault.ts';
import { filledEnv } from '../support/preset-env.ts';

type KindKey = 'anthropic' | 'api-key' | 'endpoint' | 'openai' | 'proxy';
const Probe = definePort<{ kind(key: KindKey): LoginKind }>('exclusive-routing-probe');
const owner = implementDaemon(
  definePlugin({
    id: 'ferrets',
    title: 'Login owner',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    provides: { probe: Probe },
    hooks: { offers: [{ hook: Logins }] },
  }),
  {
    build: ctx => ({
      provides: { probe: { kind: (key: KindKey) => ctx.hooks.providers(Logins).get(key) as LoginKind } },
    }),
  },
);

const HARNESSES = ['claude-code', 'codex', 'opencode', 'copilot', 'kiro'] as const;
const PRESETS = ['anthropic-api-key', 'openai-api-key', 'deepseek', 'github-copilot-api-key', 'kiro-api-key'] as const;
const KIRO = { KIRO_API_KEY: '${secret:KIRO_API_KEY}' };
const COPILOT = { COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}' };
const PROVIDERS = {
  ANTHROPIC_API_KEY: '${secret:ANTHROPIC_API_KEY}',
  OPENAI_API_KEY: '${secret:OPENAI_API_KEY}',
  DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY}',
};
const VARIANTS: readonly (readonly [string, Record<string, string>])[] = [
  ['clean', {}],
  ['+kiro', KIRO],
  ['+copilot', COPILOT],
  ['+providers', PROVIDERS],
];
const EXCLUSIVE_KEYS = ['KIRO_API_KEY', 'COPILOT_GITHUB_TOKEN'];

const loginId = (preset: string, variant: string) => `${preset}-${variant.replace('+', 'plus-')}`;
const made = (preset: string, extra: Record<string, string>): LoginFile => {
  const entry = builtInPresets().find(item => item.id === preset);
  if (entry === undefined) throw new Error(`no preset ${preset}`);
  const credential = credentialFromPreset(entry, { env: { ...filledEnv(entry), ...extra } });
  // A login file names its harness by the plugin key; the preset's stored word is converted as the Logins routes do.
  return { ...credential, harness: harnessKey(credential.harness) } as unknown as LoginFile;
};

test('a preset login keeps its own harnesses and gets only the credentials it may, whatever extra variables it carries', async () => {
  const logins = Object.fromEntries(
    PRESETS.flatMap(preset => VARIANTS.map(([variant, extra]) => [loginId(preset, variant), made(preset, extra)])),
  );
  const host = await testHost({
    plugins: [owner, daemon],
    fakes: { gate: new FakeGate(), vault: emptyVault() },
    config: { logins },
  });
  try {
    const api = host.provided(LoginsPort);
    for (const preset of PRESETS) {
      const kind = host.provided(Probe).kind(preset === 'deepseek' ? 'endpoint' : 'api-key');
      const clean = loginId(preset, 'clean');
      const base = (await api.get(clean as never))?.harnesses ?? [];
      // The clean login is the base behaviour: Copilot and Kiro logins are their tool's alone, the rest never are.
      if (preset === 'github-copilot-api-key') expect(base).toEqual(['copilot']);
      else if (preset === 'kiro-api-key') expect(base).toEqual(['kiro']);
      else expect(base).not.toContain('kiro');
      const cleanEnv = async (harness: string) => Object.keys(await kind.env(clean, harness).catch(() => ({}))).sort();
      for (const [variant] of VARIANTS) {
        const id = loginId(preset, variant);
        expect(((await api.get(id as never))?.harnesses ?? []).toSorted(), `${id} harnesses`).toEqual(base.toSorted());
        for (const harness of HARNESSES) {
          const names = await kind.env(id, harness).then(
            env => Object.keys(env).sort(),
            () => undefined,
          );
          if (!base.includes(harness)) {
            expect(names, `${id} ${harness} refused`).toBeUndefined();
            // Logins' own guard refuses a tool the login is not for; a shared harness is refused by what the login advertises.
            if (harness === 'copilot' || harness === 'kiro')
              expect(await api.launchRefusal(id, harness), `${id} ${harness}`).toContain('cannot be spent');
            continue;
          }
          const tool = harness === 'copilot' || harness === 'kiro';
          const own = harness === 'copilot' ? 'COPILOT_GITHUB_TOKEN' : 'KIRO_API_KEY';
          // An exclusive key harness gets its own key and nothing else. A shared harness gets what the clean login gave it as on
          // base: neither exclusive key ever reaches it, and the provider keys a login carries are kept (never fewer than clean).
          if (tool) expect(names, `${id} ${harness} variables`).toEqual([own]);
          else {
            expect(names, `${id} ${harness} variables`).toEqual(expect.arrayContaining(await cleanEnv(harness)));
            for (const key of EXCLUSIVE_KEYS) expect(names, `${id} ${harness} ${key}`).not.toContain(key);
            if (variant !== '+providers') expect(names, `${id} ${harness} unchanged`).toEqual(await cleanEnv(harness));
          }
        }
      }
    }
  } finally {
    await host.stop();
  }
});

test('a login with no preset that holds two tools’ keys is refused in one sentence, in either order and split over halves', async () => {
  const plain = (shape: Record<string, unknown>) => ({ harness: 'codex', store: 'environment', ...shape }) as LoginFile;
  const host = await testHost({
    plugins: [owner, daemon],
    fakes: { gate: new FakeGate(), vault: emptyVault() },
    config: {
      logins: {
        'both-a': plain({ env: { ...KIRO, ...COPILOT } }),
        'both-b': plain({ env: { ...COPILOT, ...KIRO } }),
        'both-halves': plain({ claude: { env: KIRO }, codex: { env: COPILOT } }),
        'kiro-only': plain({ env: KIRO }),
        'copilot-only': plain({ env: COPILOT }),
      },
    },
  });
  try {
    const api = host.provided(LoginsPort);
    const kind = host.provided(Probe).kind('endpoint');
    for (const id of ['both-a', 'both-b', 'both-halves']) {
      const sentence = ambiguousLoginSentence(id);
      for (const harness of HARNESSES) {
        expect(await api.launchRefusal(id, harness), `${id} ${harness}`).toBe(sentence);
        await expect(kind.env(id, harness)).rejects.toThrow(sentence);
      }
    }
    // One tool's key and no preset is still that tool's login, as before.
    expect((await api.get('kiro-only' as never))?.harnesses).toEqual(['kiro']);
    expect((await api.get('copilot-only' as never))?.harnesses).toEqual(['copilot']);
  } finally {
    await host.stop();
  }
});
