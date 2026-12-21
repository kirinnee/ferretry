import { expect, test } from 'bun:test';
import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import { additivesFixture } from './additives-fixture.ts';
import { createCauseLedger } from '../../../../daemon/lib/ferrets/causes.ts';
import { relaunchHoldGuard } from '../../../../daemon/lib/ferrets/relaunch-requirements.ts';
import { memoryCauses } from '../../../support/daemon/memory-cause-store.ts';
import { T0 } from '../../../../contract/testing/index.ts';

const settings = { model: 'model-x', effort: 'high', fast: false };

async function attempt(openAt?: string, releaseAgain = false, ordinary = false) {
  let revision = 0;
  let held = false;
  let stops = 0;
  let revisionReads = 0;
  const steps: string[] = [];
  const counts = new Map<string, number>();
  const during = async <T>(name: string, value: T): Promise<T> => {
    const count = (counts.get(name) ?? 0) + 1;
    counts.set(name, count);
    const step = `${name}:${count}`;
    await Promise.resolve();
    if (stops === 0) {
      steps.push(step);
      if (step === openAt) {
        held = true;
        revision += 1;
        if (releaseAgain) {
          held = false;
          revision += 1;
        }
      }
    }
    return value;
  };
  const w = additivesFixture({
    state: 'idle',
    session: {
      prepare: async () => {},
      stamp: async () => {},
      carry: async () => {},
      launchFacts: async () => await during('launch-facts', { model: settings.model, effort: settings.effort }),
      launchFast: async () => await during('fast', false),
      readable: async () => await during('readable', []),
      compactAt: async () => await during('compact-at', undefined),
    },
  });
  const handle = w.runner.adoptable(w.id);
  w.registry.put({ ...w.registry.get(w.id)!, handle });
  w.registry.putDetails(w.id, { options: { ...settings } });
  Object.assign(w.harness, { stagesRelaunch: true });
  w.ports.ready = async () => await during('ready', undefined);
  w.ports.stopUnconfirmed = async () => await during('stop-unconfirmed', false);
  w.ports.decide = async () => await during('admission', { allow: true as const });
  w.ports.launchParts = () => [{ parts: async () => await during('launch-parts', []) }];
  const environment = w.ports.vault!.childEnvironment.bind(w.ports.vault);
  w.ports.vault!.childEnvironment = async (...args) => await during('environment', await environment(...args));
  const ledger = createCauseLedger({ store: memoryCauses().store, boot: { read: async () => 'boot' }, now: () => T0 });
  w.ports.causes = {
    ...ledger,
    refusal: async (...args) => await during('cause-refusal', await ledger.refusal(...args)),
    begin: async (...args) => await during('cause-write', await ledger.begin(...args)),
  };
  w.runner.gone = async () => await during('pane-gone', false);
  w.ports.lastSnapshot = async () => await during('last-screen', undefined);
  const stop = w.harness.stop.bind(w.harness);
  w.harness.stop = async (...args) => {
    stops += 1;
    await stop(...args);
  };
  const result = await w.service.resume(w.id, undefined, {
    origin: PERSON_ORIGIN,
    replaceLiveTerminal: true,
    committed: async () => await during('restamp', undefined),
    ...(ordinary
      ? {}
      : {
          require: {
            exactSettings: true as const,
            stillAllowed: async () => await during('hold', !held),
            holdRevision: () => {
              revisionReads += 1;
              return revision;
            },
          },
        }),
  });
  return { w, handle, result, stops, steps, revisionReads };
}

// Discover EVERY awaited port invocation on the successful staged path before the pane is released, including
// both settings reads around each hold callback. Each case opens the screen while that promise is pending.
const baseline = await attempt();
test('the parameterised path releases and launches when no Console opens', () => {
  expect(baseline.result.ok).toBe(true);
  expect(baseline.stops).toBe(1);
  expect(baseline.w.runner.starts).toBe(1);
});

// A Console may open AND expire during admission, before the first settings read. Its changed revision must
// still invalidate the attempt: capturing the baseline after admission loses all six of these early races.
const earlySteps = baseline.steps.slice(0, baseline.steps.indexOf('launch-facts:1'));
test.each(earlySteps)('a Console opened and released during early %s refuses the stop', async step => {
  const { w, handle, result, stops } = await attempt(step, true);
  expect({ ok: result.ok, stops, starts: w.runner.starts, alive: await w.runner.alive(handle, w.id) }).toEqual({
    ok: false,
    stops: 0,
    starts: 0,
    alive: true,
  });
});

test.each(baseline.steps)('opening the Console during awaited %s never releases its pane', async step => {
  const { w, handle, result, stops } = await attempt(step);
  expect(result.ok).toBe(false);
  expect(stops).toBe(0);
  expect(w.runner.starts).toBe(0);
  expect(w.registry.get(w.id)?.state).toBe('idle');
  expect(await w.runner.alive(handle, w.id)).toBe(true);
});

test('a Console opened and released during the final settings await still invalidates the attempt', async () => {
  const step = baseline.steps.filter(step => step.startsWith('launch-facts:')).at(-1)!;
  const { result, stops, w } = await attempt(step, true);
  expect(result.ok).toBe(false);
  expect(stops).toBe(0);
  expect(w.runner.starts).toBe(0);
});

test('an ordinary restart adds no hold-revision or launch-facts reads', async () => {
  const { result, steps, revisionReads } = await attempt(undefined, false, true);
  expect(result.ok).toBe(true);
  expect(revisionReads).toBe(0);
  expect(steps.some(step => step.startsWith('launch-facts:') || step.startsWith('hold:'))).toBe(false);
});

test('unreadable, invalid and throwing synchronous hold generations refuse', () => {
  for (const value of [undefined, -1, Number.NaN, 0.5, Number.POSITIVE_INFINITY]) {
    expect(relaunchHoldGuard({ exactSettings: true, holdRevision: () => value })()).toBe(false);
  }
  expect(
    relaunchHoldGuard({
      exactSettings: true,
      holdRevision: () => {
        throw new Error('unreadable');
      },
    })(),
  ).toBe(false);
  let readable = true;
  const current = relaunchHoldGuard({ exactSettings: true, holdRevision: () => (readable ? 1 : undefined) });
  expect(current()).toBe(true);
  readable = false;
  expect(current()).toBe(false);
});
