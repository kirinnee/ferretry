/**
 * `runtime.put` with `create` and a `model`: when the model is not what the chosen profile starts on, the same change makes a
 * model set and a profile named after the runtime and puts the runtime on them.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { MODEL_SET_ITEMS, PROFILE_ITEMS, RUNTIMES_PINS, RUNTIME_ITEMS } from '../../../contract/index.ts';
import { cleanupWorlds } from '../support/fleet-world.ts';
import { change, compose, outcome } from './composed-runtimes-support.ts';
import { type AccountModelDocument, parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import { deriveAccountChange, FleetMutationRefusal } from '../../../daemon/lib/service/mutations.ts';
import { REAL_KITS } from '../../support/real-kits.ts';
import { builtInModelCatalogs, builtInPresets } from '../lib/fixtures/built-ins.ts';

afterEach(cleanupWorlds);

const model = parseAccountModel({
  version: 1,
  credentials: {
    'claude-a': { harness: 'claude', store: 'ferretry' },
    'codex-a': { harness: 'codex', store: 'ferretry' },
  },
  components: {
    instructions: { notes: { file: 'components/instructions/notes.md' } },
    modelSets: { heavy: { models: ['claude-opus-5-5', 'claude-sonnet-5-5'], default: 'claude-opus-5-5' } },
  },
  profiles: {
    fast: { layers: ['modelSets/heavy'] },
    bare: { layers: ['instructions/notes'] },
    work: { layers: ['profile/fast'] },
  },
  runtimes: { taken: { credential: 'claude-a', profile: 'fast' } },
  machine: { defaultRuntime: 'taken' },
} as AccountModelDocument);

const facts = { machineName: 'box', runningSessions: 0, kits: REAL_KITS };
const put = (over: object = {}) => ({
  kind: 'runtime.put',
  name: 'glm-work',
  create: true,
  credential: 'claude-a',
  profile: 'fast',
  addAnother: true,
  ...over,
});
const derive = (change: object, extra: object = {}) =>
  deriveAccountChange(model, change as never, { ...facts, ...extra });
const refusal = (change: object, extra: object = {}): string => {
  try {
    derive(change, extra);
  } catch (error) {
    should(error).be.instanceOf(FleetMutationRefusal);
    return (error as Error).message;
  }
  throw new Error('expected a refusal');
};

describe('runtime.put with a model', () => {
  it('makes a model set and a profile named after the runtime, layered over the chosen profile, in the same change', () => {
    const edit = derive(put({ name: 'glm-work', model: 'claude-sonnet-5-5' }));
    should(edit.model.components.modelSets['glm-work']).eql({
      models: ['claude-sonnet-5-5'],
      default: 'claude-sonnet-5-5',
    });
    should(edit.model.profiles['glm-work']?.layers).eql(['profile/fast', 'modelSets/glm-work']);
    should(edit.model.runtimes['glm-work']).containEql({ credential: 'claude-a', profile: 'glm-work' });
    should(edit.consequences.join(' ')).match(/start glm-work on claude-sonnet-5-5/);
  });

  it('works over a profile that starts on nothing, and over one that is only a base', () => {
    for (const profile of ['bare', 'work']) {
      const edit = derive(put({ name: 'on-base', profile, model: 'claude-sonnet-5-5' }));
      should(edit.model.runtimes['on-base']?.profile).equal('on-base');
    }
  });

  it('adds nothing when the model is the one the profile already starts on', () => {
    const edit = derive(put({ name: 'same', model: 'claude-opus-5-5' }));
    should(edit.model.runtimes.same?.profile).equal('fast');
    should(Object.keys(edit.model.profiles)).not.containEql('same');
  });

  it('takes a free name when the runtime name is a profile or a model set already', () => {
    const edit = derive(put({ name: 'heavy', model: 'claude-sonnet-5-5' }));
    should(edit.model.runtimes.heavy?.profile).equal('heavy-2');
    should(edit.model.components.modelSets['heavy-2']?.default).equal('claude-sonnet-5-5');
    should(
      derive(put({ name: 'fast', model: 'claude-sonnet-5-5', addAnother: true })).model.runtimes.fast?.profile,
    ).equal('fast-2');
  });

  it('refuses a model that belongs to the other tool', () => {
    should(refusal(put({ model: 'gpt-6' }))).match(/gpt-6 is a Codex model, and this runtime runs Claude Code\./);
  });

  it('refuses a model the login’s catalog does not list, naming what it offers, and takes one it does', () => {
    const sources = { catalogs: builtInModelCatalogs(), presets: builtInPresets() };
    const sentence = refusal(put({ model: 'claude-nonesuch-9' }), { modelCatalogs: sources });
    should(sentence).match(/^claude-nonesuch-9 is not a model claude-a offers for Claude Code\. It offers: /);
    should(
      derive(put({ model: 'claude-sonnet-5-5' }), { modelCatalogs: sources }).model.runtimes['glm-work'],
    ).have.property('profile');
  });

  it('is ignored on an edit, and changes nothing for a runtime added without it', () => {
    const edit = derive(put({ name: 'taken', create: false, model: 'claude-sonnet-5-5' }));
    should(edit.model.runtimes.taken?.profile).equal('fast');
    should(derive(put({ name: 'plain-add' })).model.runtimes['plain-add']?.profile).equal('fast');
  });
});

describe('runtime.put with a model through the composed daemon', () => {
  it('writes the runtime, its profile and its model set in one apply, and the runtime starts on the model', async () => {
    const { host, kernel } = await compose({ runtimes: {} });
    const added = await change(host, {
      kind: 'runtime.put',
      name: 'sonnet-work',
      credential: 'claude-you',
      profile: 'default',
      create: true,
      model: 'claude-sonnet-5-5',
    });
    should(outcome(added)).eql([200, '']);
    should(kernel.config.collection(RUNTIME_ITEMS as never).get('sonnet-work')).containEql({ profile: 'sonnet-work' });
    should(kernel.config.collection(PROFILE_ITEMS as never).get('sonnet-work')).eql({
      contents: ['profile/default', 'modelSets/sonnet-work'],
    });
    should(kernel.config.collection(MODEL_SET_ITEMS as never).get('sonnet-work')).eql({
      models: ['claude-sonnet-5-5'],
      default: 'claude-sonnet-5-5',
    });
    const row = (await host.request('GET', '/v1/runtimes'))
      .json<{ runtimes: { name: string; modelSet: { default?: string } }[] }>()
      .runtimes.find(entry => entry.name === 'sonnet-work');
    should(row?.modelSet.default).equal('claude-sonnet-5-5');
  });

  it('builds on nothing that can vanish: a made runtime pinned to a model, then every read and change still works', async () => {
    const { host, kernel } = await compose({ runtimes: {} });
    // The login was first seen while another model was the default.
    await kernel.state.update(RUNTIMES_PINS, () => ({ models: { 'claude:claude-you': 'claude-haiku-5-5' } }));
    const rows = async () =>
      (await host.request('GET', '/v1/runtimes')).json<{ runtimes: { name: string; profile: string }[] }>().runtimes;
    const generated = (await rows()).find(entry => entry.name === 'claude-you')?.profile;
    should(generated).match(/^ferretry-claude-pinned-/);
    // A profile of the person's own is not built on it either: it would dangle once that runtime is gone.
    const own = await change(host, {
      kind: 'profile.put',
      name: 'mine',
      layers: [`profile/${generated}`],
      create: true,
    });
    should(outcome(own)[1]).match(/goes away with it/);
    const add = (name: string, extra: object) =>
      change(host, {
        kind: 'runtime.put',
        name,
        credential: 'claude-you',
        profile: generated as string,
        create: true,
        addAnother: true,
        ...extra,
      });
    should(outcome(await add('sonnet-work', { model: 'claude-sonnet-5-5' }))).eql([200, '']);
    should(kernel.config.collection(PROFILE_ITEMS as never).get('sonnet-work')).eql({
      contents: ['profile/ferretry-claude', 'modelSets/sonnet-work'],
    });
    // The one Ferretry made is still there, on the model it had.
    should((await rows()).map(entry => entry.name)).containDeep(['claude-you', 'sonnet-work']);
    should(outcome(await change(host, { kind: 'runtime.label', name: 'sonnet-work', label: 'Chores' }))).eql([200, '']);
  });

  it('a profile made for one runtime is never what the next is built on', () => {
    const first = derive(put({ name: 'one', model: 'claude-sonnet-5-5' })).model;
    const second = deriveAccountChange(
      first,
      put({ name: 'two', profile: 'one', model: 'claude-opus-5-5' }) as never,
      facts,
    );
    should(second.model.profiles.two?.layers).eql(['profile/fast', 'modelSets/two']);
  });
});
