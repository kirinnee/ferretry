import { describe, expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
import {
  AGENT_ORIGIN,
  DAEMON_ORIGIN,
  PERSON_ORIGIN,
  type RuntimeStartResolution,
  type StartCheckInput,
  type StartVerdict,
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
import { NO_ASKS } from '../../../support/no-asks.ts';

/**
 * THE MODEL CHECK, in the one place it lives (`FerretsService.start`): a start by a FERRET is read against the advice (Packs' `check`);
 * a refusal is ONE sentence and writes nothing; a start that goes on with `--bypass "<reason>"` keeps the reason beside the new ferret
 * (`details.json`) and never in its start options; the owner's own starts, the daemon's, a system asker's and `--auto` are never checked;
 * a check that cannot be read lets the start through; the money limits still judge the start. Fake values only.
 */

type Checker = (input: StartCheckInput) => Promise<StartVerdict>;

const resolve = async (runtime: string, ..._rest: unknown[]): Promise<RuntimeStartResolution> => ({
  ok: true,
  harness: 'claude-code',
  login: runtime === 'rt-b' ? 'login-b' : 'login-a',
});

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

function fixture(checkStart: Checker | undefined, after?: (delayMs: number, fire: () => void) => () => void) {
  const registry = new FerretRegistry([]);
  const harness = new FakeHarness('claude-code');
  const decided: { login?: string; model?: string }[] = [];
  const asked: StartCheckInput[] = [];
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
    // Money: login `login-b` is over its budget for everybody, a bypass included.
    decide: async input => {
      decided.push({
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
    ...(checkStart === undefined
      ? {}
      : {
          checkStart: async input => {
            asked.push(input);
            return await checkStart(input);
          },
        }),
    ...(after === undefined ? {} : { after }),
    vault: { childEnvironment: async () => ok(emptyChildEnvironment()) },
    asks: NO_ASKS,
  };
  return {
    registry,
    harness,
    decided,
    asked,
    service: new FerretsService(registry, new FerretTokenDirectory(), ports),
  };
}

const SENTENCE =
  'Model Y is not a model the routing rule recommends, so nothing was started. Recommended: Model X. Run: fy new …';
const stops: Checker = async () => ({ ok: false, sentence: SENTENCE });
const passesWithReason: Checker = async input =>
  input.bypass === undefined || input.bypass.trim() === ''
    ? { ok: false, sentence: SENTENCE }
    : { ok: true, bypassed: { asked: 'Model Y', recommended: 'Model X', reason: input.bypass.trim() } };

const request = (over: { by?: 'ferret' | 'owner' | 'pack'; options?: object } = {}) => ({
  folder: '/work',
  by: over.by ?? ('ferret' as const),
  runtime: 'rt-a',
  options: { model: 'model-y', ...over.options },
});

describe('the model check of a ferret’s start', () => {
  test('a start that does not fit is refused with the one sentence, nothing written, nothing launched, no money question asked', async () => {
    const f = fixture(stops);
    const started = await f.service.start(request(), AGENT_ORIGIN);
    expect(started.ok).toBe(false);
    if (!started.ok) expect(started.error.reason).toBe(SENTENCE);
    expect(f.registry.list()).toEqual([]);
    expect(f.harness.launched).toEqual([]);
    expect(f.decided).toEqual([]);
    expect(f.asked).toEqual([{ by: 'ferret', model: 'model-y', runtime: 'rt-a' }]);
  });

  test('with a reason it starts AT ONCE, keeps the reason in details (never in the start options), and the same words reach the check trimmed by it', async () => {
    const f = fixture(passesWithReason);
    const started = await f.service.start(
      request({ options: { bypass: '  the cheap one is blind to images  ' } }),
      AGENT_ORIGIN,
    );
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const details = f.registry.detailsOf(started.value);
    expect(details?.modelCheck).toEqual({
      asked: 'Model Y',
      recommended: 'Model X',
      reason: 'the cheap one is blind to images',
      at: T0,
    });
    expect(details?.options).toMatchObject({ model: 'model-y' });
    expect(details?.options).not.toHaveProperty('bypass');
    expect(details?.options).not.toHaveProperty('modelCheck');
    expect(f.registry.get(started.value)).not.toHaveProperty('modelCheck');
    expect(f.asked[0]?.bypass).toBe('  the cheap one is blind to images  ');
  });

  test('an empty reason, and only spaces, are asked again: the check sees them and says no', async () => {
    for (const bypass of ['', '   ']) {
      const f = fixture(passesWithReason);
      const started = await f.service.start(request({ options: { bypass } }), AGENT_ORIGIN);
      expect(started.ok).toBe(false);
      expect(f.registry.list()).toEqual([]);
      expect(f.asked[0]?.bypass).toBe(bypass);
    }
  });

  test('the owner’s own start, the daemon’s, a pack’s and a person-origin start are never checked; neither is --auto', async () => {
    const f = fixture(stops);
    const cases = [
      f.service.start(request({ by: 'owner' }), PERSON_ORIGIN),
      f.service.start(request({ by: 'owner' }), DAEMON_ORIGIN),
      f.service.start(request({ by: 'pack' }), AGENT_ORIGIN),
      f.service.start(request(), PERSON_ORIGIN),
    ];
    for (const started of await Promise.all(cases)) expect(started.ok).toBe(true);
    expect(f.asked).toEqual([]);
    // An --auto start has its own chooser (`start.choose`) and always fits: no second reading.
    const auto = fixture(stops);
    await auto.service.start({ folder: '/work', by: 'ferret', options: { auto: true } }, AGENT_ORIGIN);
    expect(auto.asked).toEqual([]);
  });

  test('a check that is not bound, throws or is late lets the start through (a ferret is never stopped by a check nobody could read)', async () => {
    const none = fixture(undefined);
    expect((await none.service.start(request(), AGENT_ORIGIN)).ok).toBe(true);
    const throwing = fixture(async () => {
      throw new Error('boom');
    });
    expect((await throwing.service.start(request(), AGENT_ORIGIN)).ok).toBe(true);
    const clock = drivenClock();
    const late = fixture(() => new Promise<StartVerdict>(() => {}), clock.after);
    const pending = late.service.start(request(), AGENT_ORIGIN);
    await new Promise(resolve => setTimeout(resolve, 20));
    clock.advance(60_000);
    expect((await pending).ok).toBe(true);
  });

  test('a caller’s own modelCheck is never believed, and a bypass the check did not need is not stored', async () => {
    const f = fixture(async () => ({ ok: true }));
    const forged = { reason: 'because I say so', at: T0 };
    const started = await f.service.start(
      request({ options: { modelCheck: forged, bypass: 'not needed' } }),
      AGENT_ORIGIN,
    );
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(f.registry.detailsOf(started.value)?.modelCheck).toBeUndefined();
    expect(f.registry.detailsOf(started.value)?.options).not.toHaveProperty('bypass');
  });

  test('the money limits still judge a start that went past the advice: a login over its budget is refused with a reason too', async () => {
    const f = fixture(passesWithReason);
    const started = await f.service.start(
      { ...request({ options: { bypass: 'the cheap one is blind' } }), runtime: 'rt-b' },
      AGENT_ORIGIN,
    );
    expect(started.ok).toBe(false);
    if (!started.ok) expect(started.error.reason).toContain('over its daily budget');
    expect(f.registry.list()).toEqual([]);
  });
});
