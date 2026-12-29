import { describe, it } from 'bun:test';
import type { VerbInvocation } from '@ferretry/kernel/manifest';
import should from 'should';
import { loginAdd } from '../../../cli/lib/commands.ts';
import { DEEPSEEK_LOGIN_AS_STAGED, REAL_PROVIDER_PRESET_CATALOG } from '../../../contract/testing/index.ts';
import { fakeWorld, loginList } from './fakes.ts';

const inv = (args: string[], options: VerbInvocation['options'] = {}): VerbInvocation => ({ args, options });
const view = () =>
  ({
    id: 'chg1',
    change: { kind: 'login.add', id: 'x' },
    summary: 'Do it',
    consequences: [],
    expiresAt: '2026-12-02T10:15:00.000Z',
    state: 'pending',
  }) as never;

/** A clean home: no login yet, the daemon's real catalog, and the key already in the Vault (a synthetic name, no value). */
const cleanHome = () =>
  fakeWorld({
    gateway: {
      logins: () => loginList(),
      presets: () => REAL_PROVIDER_PRESET_CATALOG as never,
      stage: view,
      apply: () => ({ outcome: 'applied' }),
      secretNames: () => new Set(['DEEPSEEK_API_KEY']),
    },
  });

describe('login add for DeepSeek (the key dsh spends), on a clean home', () => {
  it('should stage the DeepSeek login with its one secret reference, for Claude Code, Codex and dsh to spend', async () => {
    const world = cleanHome();

    await loginAdd(world.deps, inv(['deepseek']));

    const staged = world.gateway.called('stage').map(call => call.args[0]) as unknown as Record<string, unknown>[];
    should(staged).match([{ kind: 'login.add', store: 'environment', preset: 'deepseek' }]);
    // …and it is what the daemon's own derivation turns into `DEEPSEEK_LOGIN_AS_PERSISTED`, the file other packages' end-to-end tests start a ferret on (derive-deepseek.test.ts).
    const { kind: _kind, id: _id, ...file } = staged[0] as Record<string, unknown>;
    should(file).eql(DEEPSEEK_LOGIN_AS_STAGED);
    // The key travels as a reference only, under the names the tools read it by.
    const text = JSON.stringify(staged);
    should(text).containEql('"DEEPSEEK_API_KEY":"${secret:DEEPSEEK_API_KEY}"');
    should(text).containEql('"ANTHROPIC_AUTH_TOKEN":"${secret:DEEPSEEK_API_KEY}"');
  });

  it('should offer dsh on the DeepSeek preset beside Claude Code, Codex and OpenCode, and on no other preset', () => {
    const halves = (id: string) =>
      REAL_PROVIDER_PRESET_CATALOG.presets.find(preset => preset.id === id)?.halves.map(half => half.harness);

    should(halves('deepseek')).eql(['claude-code', 'codex', 'dsh', 'opencode']);
    should(
      REAL_PROVIDER_PRESET_CATALOG.presets
        .filter(preset => preset.halves.some(half => half.harness === 'dsh'))
        .map(preset => preset.id),
    ).eql(['deepseek']);
  });
});
