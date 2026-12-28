import { describe, expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
import {
  AGENT_ORIGIN,
  PERSON_ORIGIN,
  RUNTIME_START_DEADLINE_MS,
  type RuntimeStartResolution,
  type StartChoice,
  type StartChooseInput,
} from '../../../../contract/index.ts';
import {
  emptyChildEnvironment,
  FakeHarness,
  FakeRunner,
  fenced,
  ferretId,
  T0,
} from '../../../../contract/testing/index.ts';
import { FerretsService, type FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';
import { StartLine } from '../../../../daemon/lib/ferrets/start-line.ts';
import { additivesFixture } from './additives-fixture.ts';
import { NO_ASKS } from '../../../support/no-asks.ts';

/**
 * A start with `auto: true` and no runtime (`fy new --auto`, a POST, an older fy) takes the runtime, model and effort
 * Packs chooses (`start.choose`), by name and before anything else is read, so every later gate judges them like a named
 * start. With nobody to choose it is REFUSED in a sentence, never started on the machine's default runtime. Fake values only.
 */

type Chooser = (input: StartChooseInput) => Promise<StartChoice>;

/** Runtimes: `rt-a` and `rt-b` start; `rt-down` is a runtime the machine cannot start now. */
const resolve = async (runtime: string, ..._rest: unknown[]): Promise<RuntimeStartResolution> =>
  runtime === 'rt-down'
    ? { ok: false, sentence: `runtime ${runtime} cannot start now: its login needs signing in` }
    : { ok: true, harness: 'claude-code', login: runtime === 'rt-a' ? 'login-a' : 'login-b' };

function drivenClock() {
  const timers = new Map<number, { readonly at: number; readonly fire: () => void }>();
  let now = 0;
  let next = 0;
  return {
    after: (delayMs: number, fire: () => void) => {
      next += 1;
      const id = next;
      timers.set(id, { at: now + delayMs, fire });
      return () => {
        timers.delete(id);
      };
    },
    advance: (ms: number) => {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.fire();
      }
    },
  };
}

function fixture(chooseStart: Chooser | undefined, after?: (delayMs: number, fire: () => void) => () => void) {
  const registry = new FerretRegistry([]);
  const harness = new FakeHarness('claude-code');
  const decided: { runtime?: string; login?: string; model?: string; parent?: string }[] = [];
  const asked: StartChooseInput[] = [];
  let next = 0;
  const ports: FerretsPorts = {
    now: () => T0,
    newId: () => {
      next += 1;
      return ferretId(`f${next}`);
    },
    newName: taken => {
      for (let n = 1; ; n += 1) if (!taken(`fern${n}`)) return `fern${n}`;
    },
    save: async () => {},
    saveTokens: async () => {},
    harness: key => (key === 'claude-code' ? harness : undefined),
    harnessKeys: () => ['claude-code'],
    runner: () => new FakeRunner(),
    // A caller-bound rule the list does not know: a login `login-b` may not be spent by anybody.
    decide: async input => {
      decided.push({
        ...(input.runtime === undefined ? {} : { runtime: input.runtime }),
        ...(input.login === undefined ? {} : { login: input.login }),
        ...(input.model === undefined ? {} : { model: input.model }),
      });
      return input.login === 'login-b'
        ? { allow: false, reason: 'login "login-b" is paused: over its daily budget on this machine' }
        : { allow: true };
    },
    loginStart: async () => ({ ok: true }),
    launchParts: () => [],
    sitrepSources: () => [],
    instructions: () => [],
    folder: path => ok(fenced(path)),
    changed: () => {},
    stateHomeHolding: async () => undefined,
    loginEnv: async () => ok({}),
    runtimeStart: resolve,
    // The machine's DEFAULT runtime: an `auto` start must never end up on it.
    defaultRuntime: async () => 'rt-default',
    ...(chooseStart === undefined
      ? {}
      : {
          chooseStart: async input => {
            asked.push(input);
            return await chooseStart(input);
          },
        }),
    ...(after === undefined ? {} : { after }),
    vault: { childEnvironment: async () => ok(emptyChildEnvironment()) },
    asks: NO_ASKS,
  };
  return {
    ports,
    registry,
    harness,
    decided,
    asked,
    service: new FerretsService(registry, new FerretTokenDirectory(), ports),
  };
}

const chooses =
  (runtime: string, extra: Partial<Extract<StartChoice, { ok: true }>> = {}): Chooser =>
  async () => ({
    ok: true,
    runtime,
    model: 'model-x',
    effort: 'high',
    why: `Chosen: Model X on ${runtime}.`,
    ...extra,
  });

const request = (options: object = {}) => ({
  folder: '/work',
  by: 'owner' as const,
  options: { auto: true, ...options },
});

describe('a start that asked Ferretry to choose', () => {
  test('starts on the chosen runtime, model and effort by name, without auto, and keeps the why', async () => {
    const f = fixture(chooses('rt-a'));
    const started = await f.service.start(request(), PERSON_ORIGIN);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const record = f.registry.get(started.value);
    expect(record?.runtime).toBe('rt-a');
    expect(record?.login).toBe('login-a');
    // Every later check saw the NAMED values, never the default runtime.
    expect(f.decided).toEqual([{ runtime: 'rt-a', login: 'login-a', model: 'model-x' }]);
    const details = f.registry.detailsOf(started.value);
    expect(details?.options).toMatchObject({ model: 'model-x', effort: 'high' });
    expect(details?.options).not.toHaveProperty('auto');
    expect(details?.notice).toContain('Chosen: Model X on rt-a.');
  });

  test('the caller’s model, effort and harness reach the chooser, and the effort stays the caller’s and the model is the chosen one’s id', async () => {
    const f = fixture(chooses('rt-a'));
    const started = await f.service.start(
      { ...request({ model: 'mine', effort: 'low' }), harness: 'claude-code' },
      PERSON_ORIGIN,
    );
    expect(started.ok).toBe(true);
    expect(f.asked).toEqual([{ by: 'owner', model: 'mine', harness: 'claude-code', effort: 'low' }]);
    if (started.ok)
      // The caller's label narrowed the offers; what starts is the chosen model's own id.
      expect(f.registry.detailsOf(started.value)?.options).toMatchObject({ model: 'model-x', effort: 'low' });
  });

  test('nobody to choose (no chooser bound) is a refusal in a sentence, nothing written, never the default runtime', async () => {
    const f = fixture(undefined);
    const started = await f.service.start(request(), PERSON_ORIGIN);
    expect(started.ok).toBe(false);
    if (!started.ok) {
      expect(started.error.reason).toContain('fy recommend');
      expect(started.error.reason).toContain('--runtime');
    }
    expect(f.registry.list()).toEqual([]);
    expect(f.harness.launched).toEqual([]);
    expect(f.decided).toEqual([]);
  });

  test('a chooser that throws, one that says no, and one that is late are each a refusal that writes nothing', async () => {
    const throwing = fixture(async () => {
      throw new Error('boom');
    });
    const no = fixture(async () => ({ ok: false, sentence: 'fy new --auto could not choose a model: none is ready.' }));
    const clock = drivenClock();
    const late = fixture(() => new Promise<StartChoice>(() => {}), clock.after);
    const results = [
      await throwing.service.start(request(), PERSON_ORIGIN),
      await no.service.start(request(), PERSON_ORIGIN),
      (async () => {
        const pending = late.service.start(request(), PERSON_ORIGIN);
        await new Promise(resolve => setTimeout(resolve, 20));
        clock.advance(RUNTIME_START_DEADLINE_MS);
        return await pending;
      })(),
    ];
    for (const result of await Promise.all(results)) expect(result.ok).toBe(false);
    for (const f of [throwing, no, late]) {
      expect(f.registry.list()).toEqual([]);
      expect(f.harness.launched).toEqual([]);
    }
    const sentence = await no.service.start(request(), PERSON_ORIGIN);
    if (!sentence.ok) expect(sentence.error.reason).toBe('fy new --auto could not choose a model: none is ready.');
  });

  test('naming a runtime or a login with auto is refused: the caller already chose', async () => {
    const f = fixture(chooses('rt-a'));
    expect((await f.service.start({ ...request(), runtime: 'rt-b' }, PERSON_ORIGIN)).ok).toBe(false);
    expect((await f.service.start({ ...request(), login: 'login-a' }, PERSON_ORIGIN)).ok).toBe(false);
    expect(f.asked).toEqual([]);
    expect(f.registry.list()).toEqual([]);
  });

  test('--auto never reaches a runtime or login the same caller would be refused by name', async () => {
    const byName = fixture(undefined);
    const named = await byName.service.start({ folder: '/work', by: 'owner', runtime: 'rt-b' }, PERSON_ORIGIN);
    const down = await fixture(undefined).service.start(
      { folder: '/work', by: 'owner', runtime: 'rt-down' },
      PERSON_ORIGIN,
    );
    expect(named.ok).toBe(false);
    expect(down.ok).toBe(false);

    for (const runtime of ['rt-b', 'rt-down']) {
      const f = fixture(chooses(runtime));
      const viaAuto = await f.service.start(request(), PERSON_ORIGIN);
      expect(viaAuto.ok).toBe(false);
      expect(f.registry.list()).toEqual([]);
      expect(f.harness.launched).toEqual([]);
    }
    // The same refusal sentence a named start gets: the choice adds no way round it.
    const f = fixture(chooses('rt-b'));
    const viaAuto = await f.service.start(request(), PERSON_ORIGIN);
    if (!viaAuto.ok && !named.ok) expect(viaAuto.error.reason).toBe(named.error.reason);
  });

  const alt = (runtime: string, model: string) => ({ runtime, model, why: `Chosen: ${model} on ${runtime}.` });

  test('a refusal about the runtime tries the NEXT named model, each once, and starts exactly one ferret', async () => {
    const f = fixture(chooses('rt-down', { alternatives: [alt('rt-down', 'model-y'), alt('rt-a', 'model-z')] }));
    const started = await f.service.start(request(), PERSON_ORIGIN);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(f.registry.list()).toHaveLength(1);
    expect(f.registry.get(started.value)?.runtime).toBe('rt-a');
    expect(f.registry.detailsOf(started.value)?.options).toMatchObject({ model: 'model-z' });
    const notice = f.registry.detailsOf(started.value)?.notice ?? '';
    expect(notice).toContain('Skipped:');
    expect(notice).toContain('model-x on rt-down');
    expect(notice).toContain('model-y on rt-down');
  });

  test('when every named model is refused for its runtime it is ONE refusal naming each, and nothing is written', async () => {
    const f = fixture(chooses('rt-down', { alternatives: [alt('rt-down', 'model-y')] }));
    const started = await f.service.start(request(), PERSON_ORIGIN);
    expect(started.ok).toBe(false);
    if (!started.ok) {
      expect(started.error.reason).toContain('model-x on rt-down');
      expect(started.error.reason).toContain('model-y on rt-down');
      expect(started.error.reason).toContain('nothing was started');
    }
    expect(f.registry.list()).toEqual([]);
    expect(f.harness.launched).toEqual([]);
  });

  test('a refusal about the caller or the run (a login paused by its budget) ends the start at once; no other model is tried', async () => {
    const f = fixture(chooses('rt-b', { alternatives: [alt('rt-a', 'model-y')] }));
    const started = await f.service.start(request(), PERSON_ORIGIN);
    expect(started.ok).toBe(false);
    if (!started.ok) expect(started.error.reason).toContain('over its daily budget');
    expect(f.registry.list()).toEqual([]);
    // The other candidate was never even asked about.
    expect(f.decided.map(row => row.runtime)).toEqual(['rt-b']);
  });

  test('an agent’s start that waits in the line keeps the choice by name, so releasing it can never choose again or use the default', async () => {
    // A person's start is never held; a ferret's is, so this is the line a busy computer sends a helper to.
    const f = additivesFixture({ state: 'working' });
    f.ports.stateHomeHolding = async () => undefined;
    const kid = ferretId('kid1');
    f.ports.newId = () => kid;
    f.ports.newName = () => 'kid1';
    f.ports.runtimeStart = resolve;
    const asked: StartChooseInput[] = [];
    f.ports.chooseStart = async input => {
      asked.push(input);
      return await chooses('rt-a', { alternatives: [alt('rt-b', 'model-y')] })(input);
    };
    f.ports.machineHold = () => ({ reason: 'memory', holdStarts: true, shedOptional: true });
    const files = new Map<string, unknown>();
    const line = new StartLine({
      save: async (ferret, queued) => {
        files.set(ferret, queued);
      },
      read: async ferret => files.get(ferret) as never,
      remove: async ferret => {
        files.delete(ferret);
      },
      show: (ferret, waiting) => f.registry.putQueued(ferret, waiting),
      now: () => T0,
    });
    f.service.bindStartLine(line);
    const started = await f.service.start(
      { folder: '/work', by: 'ferret', parent: ferretId('fern'), options: { auto: true } },
      AGENT_ORIGIN,
    );
    expect(started.ok).toBe(true);
    expect(f.runner.starts).toBe(0);
    expect(line.size()).toBe(1);
    const kept = JSON.stringify([...files.values()]);
    expect(kept).toContain('"runtime":"rt-a"');
    expect(kept).toContain('"model":"model-x"');
    expect(kept).not.toContain('"auto"');
    expect(kept).not.toContain('rt-default');
    // Asked once for the choice: waiting in the line is not a reason to ask again.
    expect(asked).toHaveLength(1);
  });

  test('a limited helper is refused once, with the sentence a named start gets, and nothing is written', async () => {
    const f = fixture(chooses('rt-a', { alternatives: [alt('rt-b', 'model-y')] }));
    const limited = { allow: false as const, reason: 'a helper may not start more helpers' };
    f.ports.decide = async () => limited;
    const viaAuto = await f.service.start(request(), PERSON_ORIGIN);
    const named = await f.service.start({ folder: '/work', by: 'owner', runtime: 'rt-a' }, PERSON_ORIGIN);
    expect(viaAuto.ok).toBe(false);
    expect(named.ok).toBe(false);
    if (!viaAuto.ok && !named.ok) expect(viaAuto.error.reason).toBe(named.error.reason);
    expect(f.registry.list()).toEqual([]);
    expect(f.harness.launched).toEqual([]);
  });

  test('a model the runtime does not offer tries the NEXT named model, and the notice says what was skipped and why', async () => {
    const f = fixture(chooses('rt-a', { alternatives: [{ ...alt('rt-a', 'model-y') }] }));
    f.ports.modelRefusal = async (_runtime, model) => (model === 'model-x' ? 'model-x is not offered here' : undefined);
    const started = await f.service.start(request(), PERSON_ORIGIN);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(f.registry.list()).toHaveLength(1);
    expect(f.registry.get(started.value)?.runtime).toBe('rt-a');
    expect(f.registry.detailsOf(started.value)?.options).toMatchObject({ model: 'model-y' });
    const notice = f.registry.detailsOf(started.value)?.notice ?? '';
    expect(notice).toContain('Skipped:');
    expect(notice).toContain('model-x is not offered here');
  });

  test('a thrown or late check in the runtime step ends the start; the next named model is not tried', async () => {
    const f = fixture(chooses('rt-throws', { alternatives: [alt('rt-a', 'model-y')] }));
    const checked: string[] = [];
    f.ports.runtimeStart = async runtime => {
      checked.push(runtime);
      if (runtime === 'rt-throws') throw new Error('plugin blew up');
      return await resolve(runtime);
    };
    const started = await f.service.start(request(), PERSON_ORIGIN);
    expect(started.ok).toBe(false);
    expect(checked).toEqual(['rt-throws']);
    expect(f.registry.list()).toEqual([]);
    expect(f.harness.launched).toEqual([]);
  });

  test('a rule about the caller inside the runtime step (a harness it named that the runtime does not run) ends the start', async () => {
    const f = fixture(chooses('rt-a', { alternatives: [alt('rt-b', 'model-y')] }));
    const checked: string[] = [];
    f.ports.runtimeStart = async (runtime, ...rest) => {
      checked.push(runtime);
      return { ...(await resolve(runtime, ...rest)), harness: 'codex' } as RuntimeStartResolution;
    };
    const started = await f.service.start({ ...request(), harness: 'claude-code' }, PERSON_ORIGIN);
    expect(started.ok).toBe(false);
    expect(checked).toEqual(['rt-a']);
    expect(f.registry.list()).toEqual([]);
  });

  test('once the runtime step has passed, a later refusal never leads to a second start', async () => {
    const f = fixture(chooses('rt-a', { alternatives: [alt('rt-down', 'model-y'), alt('rt-b', 'model-z')] }));
    f.ports.decide = async () => ({ allow: false, reason: 'the owner’s money stop is on' });
    const started = await f.service.start(request(), PERSON_ORIGIN);
    expect(started.ok).toBe(false);
    if (!started.ok) expect(started.error.reason).toBe('the owner’s money stop is on');
    expect(f.registry.list()).toEqual([]);
    expect(f.harness.launched).toEqual([]);
  });

  describe('the sentence shown before a start', () => {
    test('is the plugin’s own sentence, passed on whole', async () => {
      const f = fixture(chooses('rt-a'));
      f.ports.previewStart = async () => ({ ready: true, sentence: 'Auto will use Model X.' });
      expect(await f.service.previewAuto({ by: 'owner' })).toEqual({ ready: true, sentence: 'Auto will use Model X.' });
    });

    test('with nobody to ask, or a plugin that throws, it is one plain line and says it does not know', async () => {
      const without = fixture(chooses('rt-a'));
      expect(await without.service.previewAuto({ by: 'owner' })).toEqual({
        ready: true,
        sentence: 'Could not show beforehand what auto will use.',
        unknown: true,
      });
      const throwing = fixture(chooses('rt-a'));
      throwing.ports.previewStart = async () => {
        throw new Error('boom');
      };
      expect(await throwing.service.previewAuto({ by: 'owner' })).toMatchObject({ unknown: true });
    });

    test('reads only: nothing is recorded or launched', async () => {
      const f = fixture(chooses('rt-a'));
      f.ports.previewStart = async () => ({ ready: true, sentence: 'Auto will use Model X.' });
      await f.service.previewAuto({ by: 'owner' });
      expect(f.registry.list()).toEqual([]);
      expect(f.harness.launched).toEqual([]);
    });
  });
});
