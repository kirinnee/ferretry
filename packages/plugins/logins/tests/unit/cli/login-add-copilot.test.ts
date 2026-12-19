import { describe, it } from 'bun:test';
import type { VerbInvocation } from '@ferretry/kernel/manifest';
import should from 'should';
import { loginAdd } from '../../../cli/lib/commands.ts';
import { renderPresetList } from '../../../cli/lib/render.ts';
import { REAL_PROVIDER_PRESET_CATALOG } from '../../../contract/testing/index.ts';
import { fakeWorld, loginList } from './fakes.ts';

const inv = (args: string[], options: VerbInvocation['options'] = {}): VerbInvocation => ({ args, options });
const view = () =>
  ({
    id: 'chg1',
    change: { kind: 'login.add', id: 'x' },
    summary: 'Do it',
    consequences: [],
    expiresAt: '2026-11-01T10:15:00.000Z',
    state: 'pending',
  }) as never;

/** A clean home: no login yet, the daemon's real catalog, and the token already in the Vault (a synthetic name, no value). */
const cleanHome = () =>
  fakeWorld({
    gateway: {
      logins: () => loginList(),
      presets: () => REAL_PROVIDER_PRESET_CATALOG as never,
      stage: view,
      apply: () => ({ outcome: 'applied' }),
      secretNames: () => new Set(['COPILOT_GITHUB_TOKEN']),
    },
  });

describe('login add for GitHub Copilot, on a clean home', () => {
  it('should stage the Copilot token login by its provider id, written under the preset’s own CLI', async () => {
    const world = cleanHome();

    await loginAdd(world.deps, inv(['github-copilot-api-key']));

    should(world.gateway.called('stage').map(call => call.args[0])).match([
      {
        kind: 'login.add',
        harness: 'codex',
        store: 'environment',
        preset: 'github-copilot-api-key',
        env: { COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}' },
      },
    ]);
  });

  it('should stage it from `codex --preset github-copilot-api-key` too', async () => {
    const world = cleanHome();

    await loginAdd(world.deps, inv(['codex'], { preset: 'github-copilot-api-key' }));

    should(world.gateway.called('stage').map(call => call.args[0])).match([
      { kind: 'login.add', harness: 'codex', preset: 'github-copilot-api-key' },
    ]);
  });

  it('should still refuse the token for Claude Code, which cannot spend it', async () => {
    const world = cleanHome();

    await loginAdd(world.deps, inv(['claude'], { preset: 'github-copilot-api-key' })).then(
      () => should.fail(undefined, undefined, 'it should have refused'),
      (error: Error) => should(error.message).equal('GitHub Copilot token does not drive Claude Code'),
    );
    should(world.gateway.called('stage')).be.empty();
  });

  it('should list the preset as Copilot only, not "not offered"', () => {
    const text = renderPresetList(REAL_PROVIDER_PRESET_CATALOG as never, 'fy');

    should(text).match(/github-copilot-api-key {2}GitHub Copilot token {2}\(Copilot only\)/u);
    should(text).not.match(/github-copilot-api-key.*not offered/u);
  });
});
