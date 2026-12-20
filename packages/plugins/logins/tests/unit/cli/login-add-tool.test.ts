import { describe, it } from 'bun:test';
import type { VerbInvocation } from '@ferretry/kernel/manifest';
import should from 'should';
import { loginAdd } from '../../../cli/lib/commands.ts';
import { renderLoginList } from '../../../cli/lib/render.ts';
import type { ProviderPresetCatalog } from '../../../contract/index.ts';
import { REAL_PROVIDER_PRESET_CATALOG } from '../../../contract/testing/index.ts';
import manifest from '../../../manifest.ts';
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

/** The daemon's real presets, with the tool list the daemon's registry adds to that route (one tool needs its own CLI). */
const catalog = (): ProviderPresetCatalog => {
  const withOpencode = REAL_PROVIDER_PRESET_CATALOG.presets.map(preset =>
    preset.id === 'deepseek' || preset.id === 'zai-glm'
      ? { ...preset, halves: [...preset.halves, { harness: 'opencode', offered: { available: true }, models: [] }] }
      : preset,
  );
  return {
    ...REAL_PROVIDER_PRESET_CATALOG,
    presets: withOpencode,
    tools: [
      { key: 'claude-code', label: 'Claude Code' },
      { key: 'codex', label: 'Codex' },
      { key: 'kiro', label: 'Kiro' },
      { key: 'copilot', label: 'GitHub Copilot' },
      { key: 'opencode', label: 'OpenCode' },
      { key: 'dsh', label: 'dsh' },
      { key: 'antigravity', label: 'Antigravity', machine: true },
    ],
  } as never;
};

const home = () =>
  fakeWorld({
    gateway: {
      logins: () => loginList(),
      presets: catalog,
      stage: view,
      apply: () => ({ outcome: 'applied' }),
      secretNames: () => new Set(['KIRO_API_KEY', 'COPILOT_GITHUB_TOKEN', 'DEEPSEEK_API_KEY', 'ZAI_API_KEY']),
    },
  });

describe('login add <tool> for a tool the daemon registers', () => {
  it('should resolve `kiro` to its one provider preset', async () => {
    const world = home();

    await loginAdd(world.deps, inv(['kiro']));

    should(world.gateway.called('stage').map(call => call.args[0])).match([
      {
        kind: 'login.add',
        store: 'environment',
        preset: 'kiro-api-key',
        env: { KIRO_API_KEY: '${secret:KIRO_API_KEY}' },
      },
    ]);
  });

  it('should list the providers Copilot works with — the GitHub token and a z.ai key — and stage nothing', async () => {
    const world = home();

    await loginAdd(world.deps, inv(['copilot'])).then(
      () => should.fail(undefined, undefined, 'it should have refused'),
      (error: Error) => {
        should(error.message).startWith('GitHub Copilot works with several providers. Pick one:');
        should(error.message).containEql('fz login add github-copilot-api-key');
        should(error.message).containEql('fz login add zai-glm');
      },
    );
    should(world.gateway.called('stage')).be.empty();
  });

  it('should make a z.ai login that carries Copilot beside Claude Code when it is added by its provider id', async () => {
    const world = home();

    await loginAdd(world.deps, inv(['zai-glm']));

    should(world.gateway.called('stage').map(call => call.args[0])).match([
      { kind: 'login.add', harness: 'claude-code', preset: 'zai-glm' },
    ]);
  });

  it('should resolve `dsh` to the provider whose key it spends', async () => {
    const world = home();

    await loginAdd(world.deps, inv(['dsh']));

    should(world.gateway.called('stage').map(call => call.args[0])).match([{ kind: 'login.add', preset: 'deepseek' }]);
  });

  it('should list the providers when a tool works with several, and stage nothing', async () => {
    const world = home();

    await loginAdd(world.deps, inv(['opencode'])).then(
      () => should.fail(undefined, undefined, 'it should have refused'),
      (error: Error) => {
        should(error.message).startWith('OpenCode works with several providers. Pick one:');
        should(error.message).containEql('fz login add deepseek');
        should(error.message).containEql('fz login add zai-glm');
      },
    );
    should(world.gateway.called('stage')).be.empty();
  });

  it('should say a tool with its own CLI signs in once per machine, and point at the runtime', async () => {
    const world = home();

    await loginAdd(world.deps, inv(['antigravity'])).then(
      () => should.fail(undefined, undefined, 'it should have refused'),
      (error: Error) =>
        should(error.message).equal(
          'Antigravity signs in with its own CLI, once per machine. Add a runtime: fz runtime add <name> --harness antigravity',
        ),
    );
    should(world.gateway.called('stage')).be.empty();
  });

  it('should say a registered tool no provider can sign in has none, and stage nothing', async () => {
    const world = fakeWorld({
      gateway: {
        logins: () => loginList(),
        presets: () => ({ ...catalog(), tools: [{ key: 'tinker', label: 'Tinker' }] }) as never,
        stage: view,
      },
    });

    await should(loginAdd(world.deps, inv(['tinker']))).be.rejectedWith(
      'Tinker has no provider to sign in with: see `fz login presets`',
    );
    should(world.gateway.called('stage')).be.empty();
  });

  it('should keep a provider’s own id as the provider, and claude as Claude Code', async () => {
    const world = home();

    await loginAdd(world.deps, inv(['kiro-api-key']));
    await loginAdd(world.deps, inv(['claude'], { 'no-sign-in': true }));

    should(world.gateway.called('stage').map(call => call.args[0])).match([
      { preset: 'kiro-api-key' },
      { harness: 'claude-code' },
    ]);
  });

  it('should still say "no provider" for a word that is neither a tool nor a provider', async () => {
    const world = home();

    await should(loginAdd(world.deps, inv(['nonesuch']))).be.rejectedWith(
      'There is no provider "nonesuch": see `fz login presets`',
    );
  });

  it('should name the registered tools in the "name a tool" refusal, leaving out the machine-wide one', async () => {
    const world = home();

    await should(loginAdd(world.deps, inv([]))).be.rejectedWith(
      'Name a tool (claude, codex, kiro, copilot, opencode, dsh) or a provider: fz login add <tool-or-provider> — see `fz login presets`',
    );
  });
});

describe('login add words that name no harness', () => {
  it('should not name any tool in the `login add` help', () => {
    const verb = manifest.actions?.cli?.find(entry => entry.verb === 'login add');
    should(verb).be.ok();
    const words = JSON.stringify(verb).toLowerCase();

    should(words).not.match(/claude|codex|kiro|copilot|opencode|antigravity|dsh/u);
  });

  it('should send a person with no login to the tool and provider lists, not to two named tools', () => {
    const text = renderLoginList(loginList(), 'fz', 0);

    should(text).not.match(/claude|codex/iu);
    should(text).containEql('fz runtime scan');
    should(text).containEql('fz login presets');
  });
});
