/**
 * W1-17: when the machine's own window stops, the owner gets ONE request with a picture of the window; "I'll finish it" hands the
 * window over and the recovery verifies signed-in afterwards; "Stop" closes it. Only the machine's own window (a cleared sign-in)
 * does this: a ferret's page keeps the old hand-over.
 */
import { describe, expect, it } from 'bun:test';
import type {
  BrowserClearedSignIn,
  BrowserIdentityGuide,
  BrowserLoginFacts,
  BrowserRecoveryAct,
  BrowserStopAsk,
  BrowserStopChoice,
} from '../../../contract/port.ts';
import { PageLifetime } from '../../../daemon/pages/lifetime.ts';
import { LoginRecovery, type LoginRecoveryPorts } from '../../../daemon/tools/recovery.ts';
import type { RecoveryControl } from '../../../daemon/tools/recovery-page.ts';

const facts = (host: string, over: Partial<BrowserLoginFacts> = {}): BrowserLoginFacts => ({
  host,
  url: `https://${host}/home`,
  login: false,
  chooser: false,
  passwordForm: false,
  fields: [],
  buttons: [],
  verify: false,
  ...over,
});
const SITE = facts('site.example');
const UNREADABLE = facts('site.example', { login: true });
const ELSEWHERE = facts('evil.example', { login: true });
const STOP: BrowserRecoveryAct = { do: 'hand-over', stop: { step: 'unknown', why: 'the screen could not be read' } };
const runner: LoginRecoveryPorts['act'] = async (_target, _op, work) => ({ ok: true, value: await work({} as never) });
const base = { sessionId: 'f1', page: 'win', identity: 'work', from: 'site.example', origin: 'https://site.example' };
const cleared: BrowserClearedSignIn = { signIn: 'si_1', nodes: ['si_1'], hosts: { si_1: ['https://site.example'] } };
const MACHINE = { ...base, cleared };
const PICTURE = 'cGljdHVyZQ==';

interface Options {
  readonly pages: BrowserLoginFacts[];
  readonly act: BrowserRecoveryAct;
  /** What the guide's `stopped` does: raise a request with this choice, or answer nothing. */
  readonly choice: Promise<BrowserStopChoice> | 'unraised' | 'absent';
  readonly picture?: 'taken' | 'refused';
}

function world(options: Options) {
  const lifetime = new PageLifetime();
  let at = 0;
  const stopped: BrowserStopAsk[] = [];
  const signedBack: string[] = [];
  const shots: string[] = [];
  let handedOver = 0;
  const guide: BrowserIdentityGuide = {
    identityFor: async () => ({ none: true }),
    names: async () => [],
    beginSignIn: async () => ({ release: () => undefined, live: () => true }),
    signedIn: async () => true,
    signedBack: async a => void signedBack.push(a.host),
    next: async a => (a.facts.login ? options.act : { do: 'none' }),
    ...(options.choice === 'absent'
      ? {}
      : {
          stopped: async (a: BrowserStopAsk) => {
            stopped.push(a);
            return options.choice === 'unraised'
              ? undefined
              : { request: 'A7', choice: options.choice as Promise<BrowserStopChoice> };
          },
        }),
  };
  const ports: LoginRecoveryPorts = {
    guide: () => guide,
    act: runner,
    browser: {
      pageLifetime: () => lifetime,
      status: async () => ({ state: 'running', pages: [{ id: 'win', identity: 'work' }] }) as never,
      actOnPage: async (_s, _k, action, guard) => {
        const current = options.pages[Math.min(at, options.pages.length - 1)] as BrowserLoginFacts;
        const after = await guard?.({
          document: async () => String(at),
          origin: async () => 'https://site.example',
          host: async () => current.host,
          login: async () => current,
        });
        await after?.({ document: async () => String(at) });
        if (action.action === 'screenshot') {
          shots.push(action.action);
          if (options.picture === 'refused') throw new Error('no picture while a value is held');
          return { result: { screenshotBase64: PICTURE, screenshotFormat: 'png' } } as never;
        }
        return {} as never;
      },
    },
    raise: async () => ({ outcome: 'filled', settled: Promise.resolve('refused') }),
    sleep: async () => undefined,
    nowMs: () => 1000,
    profileOf: async () => 'work',
  };
  const control: RecoveryControl = {
    guard: () => undefined,
    handOver: async () => {
      handedOver += 1;
      at += 1;
      return { handedBack: Promise.resolve('answered' as const) };
    },
    lifetime,
  };
  return {
    recovery: new LoginRecovery(ports),
    control,
    stopped,
    signedBack,
    shots,
    handedOver: () => handedOver,
  };
}

/** Runs a recovery to the end and waits for its `over` (the window closing). */
async function run(w: ReturnType<typeof world>, ask = MACHINE) {
  let closed = 0;
  let closing: () => void = () => undefined;
  const closedOnce = new Promise<void>(resolve => (closing = resolve));
  const result = await w.recovery.signIn(ask, w.control, async () => {
    closed += 1;
    closing();
  });
  return { result, closedOnce, closed: () => closed };
}

describe('a stop in the machine’s own window', () => {
  it('should raise ONE request with the masked picture, name the step and why, and wait for the owner', async () => {
    const w = world({ pages: [UNREADABLE], act: STOP, choice: new Promise<BrowserStopChoice>(() => undefined) });

    const { result, closed } = await run(w);

    expect(result.kind).toBe('waiting');
    expect(result.request).toBe('A7');
    expect(result.say).toContain('at the unknown step, the screen could not be read');
    expect(result.say).toContain('one request with a picture');
    expect(w.stopped).toEqual([
      {
        ferret: 'f1',
        identity: 'work',
        host: 'site.example',
        step: 'unknown',
        why: 'the screen could not be read',
        signIn: 'si_1',
        picture: PICTURE,
      },
    ]);
    expect(w.shots).toHaveLength(1);
    expect(w.handedOver()).toBe(0);
    // The window stays open while the owner decides.
    expect(closed()).toBe(0);
  });

  it('should still raise the request, without a picture, when the browser refuses to take one', async () => {
    const w = world({ pages: [UNREADABLE], act: STOP, choice: new Promise(() => undefined), picture: 'refused' });

    const { result } = await run(w);

    expect(result.kind).toBe('waiting');
    expect(w.stopped).toHaveLength(1);
    expect(w.stopped[0]).not.toHaveProperty('picture');
  });

  it('should hand the window over on "finish", then read the page again and verify signed-in', async () => {
    const w = world({ pages: [UNREADABLE, SITE], act: STOP, choice: Promise.resolve('finish') });

    const { closedOnce, result } = await run(w);
    await closedOnce;

    expect(result.kind).toBe('waiting');
    expect(w.handedOver()).toBe(1);
    // The re-check: the page is the site again AND the identity observer vouched, so the sign-back-in is logged.
    expect(w.signedBack).toEqual(['site.example']);
    expect(w.stopped).toHaveLength(1);
  });

  it('should not log a sign-in the owner did not finish', async () => {
    const w = world({ pages: [UNREADABLE, UNREADABLE], act: STOP, choice: Promise.resolve('finish') });

    const { closedOnce } = await run(w);
    await closedOnce;

    expect(w.signedBack).toEqual([]);
    // A second stop is never a second request.
    expect(w.stopped).toHaveLength(1);
  });

  it('should close the window and press nothing more on "stop"', async () => {
    const w = world({ pages: [UNREADABLE, SITE], act: STOP, choice: Promise.resolve('stop') });

    const { closedOnce } = await run(w);
    await closedOnce;

    expect(w.handedOver()).toBe(0);
    expect(w.signedBack).toEqual([]);
  });

  it('should close the window when no answer will come', async () => {
    const w = world({ pages: [UNREADABLE], act: STOP, choice: Promise.resolve('gone') });

    const { closedOnce } = await run(w);
    await closedOnce;

    expect(w.handedOver()).toBe(0);
  });

  it('should stop at a host the recipe is not bound to, with the host step', async () => {
    const w = world({
      pages: [ELSEWHERE],
      act: { do: 'raise', signIn: 'si_1' },
      choice: new Promise(() => undefined),
    });

    const { result } = await run(w);

    expect(result.kind).toBe('waiting');
    expect(w.stopped.map(each => [each.step, each.host])).toEqual([['host', 'evil.example']]);
    expect(w.stopped[0]?.why).toBe('unexpected host evil.example');
  });

  it('should fall back to the old hand-over when Accounts could not raise a request', async () => {
    const w = world({ pages: [UNREADABLE], act: STOP, choice: 'unraised' });

    const { result } = await run(w);

    expect(result.kind).toBe('stopped');
    expect(result.say).toContain('handed to the owner');
    expect(w.handedOver()).toBe(1);
  });

  it('should keep the old hand-over when the guide has no stopped request', async () => {
    const w = world({ pages: [UNREADABLE], act: STOP, choice: 'absent' });

    const { result } = await run(w);

    expect(result.kind).toBe('stopped');
    expect(w.handedOver()).toBe(1);
  });

  it('should not raise a request for a page a ferret holds (no cleared sign-in)', async () => {
    const w = world({ pages: [UNREADABLE], act: STOP, choice: new Promise(() => undefined) });

    const { result } = await run(w, base as typeof MACHINE);

    expect(result.kind).toBe('stopped');
    expect(w.stopped).toEqual([]);
    expect(w.handedOver()).toBe(1);
  });
});
