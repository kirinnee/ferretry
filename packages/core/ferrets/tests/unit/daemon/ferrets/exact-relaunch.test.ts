import { expect, test } from 'bun:test';
import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import { additivesFixture } from './additives-fixture.ts';
import { relaunchRequirements } from '../../../../daemon/lib/ferrets/relaunch-requirements.ts';
import { createCauseLedger } from '../../../../daemon/lib/ferrets/causes.ts';
import { memoryCauses } from '../../../support/daemon/memory-cause-store.ts';
import { T0 } from '../../../../contract/testing/index.ts';

const settings = { model: 'model-x', effort: 'high', fast: false };

function world() {
  const live: { model: string; effort?: string; fast?: boolean } = { ...settings };
  const f = additivesFixture({
    state: 'idle',
    session: {
      prepare: async () => {},
      stamp: async () => {},
      carry: async () => {},
      launchFacts: async () => ({ model: live.model, ...(live.effort === undefined ? {} : { effort: live.effort }) }),
      launchFast: async () => live.fast,
    },
  });
  f.registry.putDetails(f.id, { options: { ...settings } });
  let commits = 0;
  const resume = async (require = { exactSettings: true as const, stillAllowed: async () => true }) =>
    await f.service.resume(f.id, undefined, {
      origin: PERSON_ORIGIN,
      replaceLiveTerminal: true,
      require,
      committed: async () => {
        commits += 1;
      },
    });
  return { ...f, live, resume, commits: () => commits };
}

for (const change of ['model', 'effort', 'fast'] as const) {
  test(`an exact relaunch refuses a changed live ${change} before commit or launch`, async () => {
    const w = world();
    if (change === 'fast') {
      w.live.fast = true;
      w.ports.decide = async input =>
        input.fast === true ? { allow: false, code: 'fast_unverified', reason: 'unverified' } : { allow: true };
    } else w.live[change] = 'changed';
    const before = w.registry.get(w.id);
    expect((await w.resume()).ok).toBe(false);
    expect(w.commits()).toBe(0);
    expect(w.runner.starts).toBe(0);
    expect(w.registry.get(w.id)).toEqual(before);
  });
}

test('an exact relaunch refuses defaults and unknown live settings', async () => {
  for (const missing of ['model', 'effort', 'fast'] as const) {
    const w = world();
    if (missing === 'fast') delete w.live.fast;
    else w.registry.putDetails(w.id, { options: { ...settings, [missing]: undefined } });
    expect((await w.resume()).ok).toBe(false);
    expect(w.commits()).toBe(0);
    expect(w.runner.starts).toBe(0);
  }
});

test('an exact relaunch refuses a late hold after admission', async () => {
  const w = world();
  let held = false;
  w.ports.decide = async () => {
    held = true;
    return { allow: true };
  };
  expect((await w.resume({ exactSettings: true, stillAllowed: async () => !held })).ok).toBe(false);
  expect(w.commits()).toBe(0);
  expect(w.runner.starts).toBe(0);
});

test('an exact relaunch permits proved identical settings', async () => {
  const w = world();
  expect((await w.resume()).ok).toBe(true);
  expect(w.commits()).toBe(1);
  expect(w.harness.launched.at(-1)).toMatchObject({
    model: settings.model,
    effort: settings.effort,
    options: settings,
  });
});

test('an exact relaunch refuses a live model changed during the awaited hold check', async () => {
  const w = world();
  expect(
    (
      await w.resume({
        exactSettings: true,
        stillAllowed: async () => {
          w.live.model = 'new-live-model';
          return true;
        },
      })
    ).ok,
  ).toBe(false);
  expect(w.commits()).toBe(0);
  expect(w.runner.starts).toBe(0);
});

test('an exact relaunch refuses a transition to working during the restamp', async () => {
  const w = world();
  const before = w.registry.get(w.id)!;
  const result = await w.service.resume(w.id, undefined, {
    origin: PERSON_ORIGIN,
    replaceLiveTerminal: true,
    require: { exactSettings: true, stillAllowed: async () => true },
    committed: async () => {
      w.registry.put({ ...before, state: 'working' });
    },
  });
  expect(result.ok).toBe(false);
  expect(w.runner.starts).toBe(0);
  expect(w.registry.get(w.id)?.state).toBe('working');
});

test('a refusing staged exact relaunch never calls a launch-part provider', async () => {
  const w = world();
  Object.assign(w.harness, { stagesRelaunch: true });
  let parts = 0;
  w.ports.launchParts = () => [
    {
      parts: async () => {
        parts += 1;
        return [];
      },
    },
  ];
  expect((await w.resume({ exactSettings: true, stillAllowed: async () => false })).ok).toBe(false);
  expect(parts).toBe(0);
  expect(w.commits()).toBe(0);
  expect(w.runner.starts).toBe(0);
});

test('a hold acquired during staged launch preparation refuses before any provider runs', async () => {
  const w = world();
  Object.assign(w.harness, { stagesRelaunch: true });
  let held = false;
  let parts = 0;
  w.ports.session!.readable = async () => {
    held = true;
    return [];
  };
  w.ports.launchParts = () => [
    {
      parts: async () => {
        parts += 1;
        return [];
      },
    },
  ];
  expect((await w.resume({ exactSettings: true, stillAllowed: async () => !held })).ok).toBe(false);
  expect(parts).toBe(0);
  expect(w.commits()).toBe(0);
});

test('a staged exact relaunch checks again after its providers before committing', async () => {
  const w = world();
  Object.assign(w.harness, { stagesRelaunch: true });
  w.ports.launchParts = () => [
    {
      parts: async () => {
        w.live.model = 'changed';
        return [];
      },
    },
  ];
  expect((await w.resume()).ok).toBe(false);
  expect(w.commits()).toBe(0);
  expect(w.runner.starts).toBe(0);
});

test('a staged exact relaunch launches when its settings and holds stay current', async () => {
  const w = world();
  Object.assign(w.harness, { stagesRelaunch: true });
  expect((await w.resume()).ok).toBe(true);
  expect(w.commits()).toBe(1);
  expect(w.runner.starts).toBe(1);
});

for (const change of ['model', 'effort', 'fast'] as const) {
  test(`an exact relaunch refuses stored ${change} changed during restamp`, async () => {
    const w = world();
    const result = await w.service.resume(w.id, undefined, {
      origin: PERSON_ORIGIN,
      replaceLiveTerminal: true,
      require: { exactSettings: true },
      committed: async () => {
        w.registry.putDetails(w.id, { options: { ...settings, [change]: change === 'fast' ? true : 'changed' } });
      },
    });
    expect(result.ok).toBe(false);
    expect(w.runner.starts).toBe(0);
  });
}

test('an exact relaunch checks again after the cause is written', async () => {
  const w = world();
  const memory = memoryCauses();
  w.ports.causes = createCauseLedger({ store: memory.store, boot: { read: async () => 'boot' }, now: () => T0 });
  const begin = w.ports.causes.begin;
  w.ports.causes.begin = async (...args) => {
    const result = await begin(...args);
    w.registry.put({ ...w.registry.get(w.id)!, state: 'working' });
    return result;
  };
  expect((await w.resume()).ok).toBe(false);
  expect(w.runner.starts).toBe(0);
  expect(w.registry.get(w.id)?.state).toBe('working');
});

for (const change of ['hold', 'state', 'model'] as const) {
  test(`an exact relaunch refuses a late ${change} while the old screen is captured`, async () => {
    const w = world();
    const handle = w.runner.adoptable(w.id);
    w.registry.put({ ...w.registry.get(w.id)!, handle });
    let held = false;
    let stops = 0;
    w.harness.stop = async () => {
      stops += 1;
    };
    w.ports.lastSnapshot = async () => {
      if (change === 'hold') held = true;
      if (change === 'model') w.live.model = 'changed';
      if (change === 'state') w.registry.put({ ...w.registry.get(w.id)!, state: 'working' });
    };
    expect((await w.resume({ exactSettings: true, stillAllowed: async () => !held })).ok).toBe(false);
    expect(stops).toBe(0);
    expect(w.runner.starts).toBe(0);
    expect(await w.runner.alive(handle, w.id)).toBe(true);
  });
}

test('a guarded relaunch releases a live pane only after a final fresh check', async () => {
  const w = world();
  const handle = w.runner.adoptable(w.id);
  w.registry.put({ ...w.registry.get(w.id)!, handle });
  expect((await w.resume()).ok).toBe(true);
  expect(await w.runner.alive(handle, w.id)).toBe(false);
  expect(w.runner.starts).toBe(1);
});

for (const read of [1, 2])
  test(`the final pane guard catches a Console opened during settings read ${read}`, async () => {
    const w = world();
    const handle = w.runner.adoptable(w.id);
    w.registry.put({ ...w.registry.get(w.id)!, handle });
    let releasing = false;
    let held = false;
    let revision = 0;
    let reads = 0;
    let stops = 0;
    w.ports.lastSnapshot = async () => {
      releasing = true;
    };
    w.ports.session!.launchFacts = async () => {
      if (releasing && ++reads === read) {
        held = true;
        revision += 1;
      }
      return { model: settings.model, effort: settings.effort };
    };
    w.harness.stop = async () => {
      stops += 1;
    };
    const require = { exactSettings: true as const, stillAllowed: async () => !held, holdRevision: () => revision };
    expect((await w.resume(require)).ok).toBe(false);
    expect(stops).toBe(0);
    expect(w.runner.starts).toBe(0);
    expect(await w.runner.alive(handle, w.id)).toBe(true);
  });

test('an exact relaunch rereads the registry synchronously after the final awaited caller check', async () => {
  const w = world();
  const before = w.registry.get(w.id)!;
  const result = await w.resume({
    exactSettings: true,
    stillAllowed: async () => {
      w.registry.put({ ...before, state: 'working' });
      return true;
    },
  });
  expect(result.ok).toBe(false);
  expect(w.commits()).toBe(0);
  expect(w.runner.starts).toBe(0);
});

test('an ordinary relaunch retains its existing fast downgrade behaviour', async () => {
  const w = world();
  w.live.fast = true;
  w.ports.decide = async input =>
    input.fast === true ? { allow: false, code: 'fast_unverified', reason: 'unverified' } : { allow: true };
  expect((await w.service.resume(w.id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true })).ok).toBe(true);
  expect(w.harness.launched.at(-1)?.options?.fast).toBe(false);
});

test('exact checks fail closed on unreadable live facts or a throwing hold, and allow no callback', async () => {
  const w = world();
  const read = {
    launchFacts: async () => ({ model: settings.model, effort: settings.effort }),
    launchFast: async () => false,
  };
  expect(await relaunchRequirements(undefined, w.id, settings, false, read)).toBeUndefined();
  expect(await relaunchRequirements({ exactSettings: true }, w.id, settings, false, read)).toBeUndefined();
  expect(await relaunchRequirements({ exactSettings: true }, w.id, settings, false, undefined)).toContain('unknown');
  expect(
    await relaunchRequirements({ exactSettings: true }, w.id, settings, false, {
      launchFacts: async () => {
        throw new Error('unreadable');
      },
      launchFast: async () => {
        throw new Error('unreadable');
      },
    }),
  ).toContain('unknown');
  expect(
    await w.resume({
      exactSettings: true,
      stillAllowed: async () => {
        throw new Error('unreadable');
      },
    }),
  ).toMatchObject({ ok: false });
});
