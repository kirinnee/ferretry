import { expect, test } from 'bun:test';
import { PERSON_ORIGIN, type MoveOptions } from '../../../../contract/index.ts';
import { additivesFixture } from './additives-fixture.ts';

const settings = { model: 'model-x', effort: 'high', fast: false };
function world() {
  const w = additivesFixture({
    state: 'idle',
    session: {
      prepare: async () => {},
      stamp: async () => {},
      carry: async () => {},
      launchFacts: async () => settings,
      launchFast: async () => false,
    },
  });
  const handle = w.runner.adoptable(w.id);
  w.registry.put({ ...w.registry.get(w.id)!, handle });
  w.registry.putDetails(w.id, { options: settings });
  const resume = async (require?: MoveOptions['require']) =>
    await w.service.resume(w.id, undefined, {
      origin: PERSON_ORIGIN,
      replaceLiveTerminal: true,
      ...(require === undefined ? {} : { require }),
    });
  return { ...w, handle, resume };
}

test('a refused stop claim leaves the live pane and registry untouched', async () => {
  const w = world();
  const before = w.registry.get(w.id);
  let claims = 0;
  const result = await w.resume({
    exactSettings: true,
    claimForStop: () => {
      claims++;
      return undefined;
    },
  });
  expect(result.ok).toBe(false);
  expect(claims).toBe(1);
  expect(w.registry.get(w.id)).toEqual(before);
  expect(await w.runner.alive(w.handle, w.id)).toBe(true);
  expect(w.runner.starts).toBe(0);
});

for (const outcome of ['success', 'stop-error', 'launch-refusal', 'launch-error'] as const) {
  test(`a stop claim spans runner discovery and replacement, and releases on ${outcome}`, async () => {
    const w = world();
    let claimed = false;
    let releases = 0;
    const stop = w.harness.stop.bind(w.harness);
    w.harness.stop = async (...args) => {
      await Promise.resolve(); // the runner's pane/process discovery
      expect(claimed).toBe(true);
      if (outcome === 'stop-error') throw new Error('runner refused stop');
      await stop(...args);
    };
    const launch = w.harness.start.bind(w.harness);
    w.harness.start = async (...args) => {
      expect(claimed).toBe(true);
      if (outcome === 'launch-error') throw new Error('runner refused replacement');
      return await launch(...args);
    };
    if (outcome === 'launch-refusal')
      w.ports.session!.prepare = async () => {
        expect(claimed).toBe(true);
        throw new Error('session preparation refused');
      };
    const run = w.resume({
      exactSettings: true,
      claimForStop: () => {
        claimed = true;
        return {
          valid: () => claimed,
          release: () => {
            releases++;
            claimed = false;
          },
        };
      },
    });
    if (outcome === 'stop-error') await expect(run).rejects.toThrow('runner refused stop');
    else expect((await run).ok).toBe(outcome === 'success');
    expect(releases).toBe(1);
    expect(claimed).toBe(false);
  });
}

test('a guarded move captures the hold revision before its first ready await and carries it into resume', async () => {
  const w = world();
  let revision = 0;
  let first = true;
  w.ports.ready = async () => {
    if (first) {
      first = false;
      revision += 2;
    }
  };
  w.ports.move = async (_id, _runtime, options) => {
    const result = await w.resume(options.require);
    expect(result.ok).toBe(false);
  };
  await w.service.move(w.id, 'same', {
    origin: PERSON_ORIGIN,
    require: {
      exactSettings: true,
      holdRevision: () => revision,
    },
  });
  expect(await w.runner.alive(w.handle, w.id)).toBe(true);
  expect(w.runner.starts).toBe(0);
});
