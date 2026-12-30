/** W1-16 part 2: the recovery acts on the step it reads, checks "signed in" after every step, and tells Accounts the order. */
import { describe, expect, it } from 'bun:test';
import type {
  BrowserIdentityGuide,
  BrowserLoginFacts,
  BrowserRecoveryAct,
  BrowserSeenStep,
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
const USER = [{ selector: '#u', role: 'username' as const }];
const PASS = [{ selector: '#p', role: 'password' as const }];
const split = (fields: BrowserLoginFacts['fields'], kind: 'username' | 'password'): BrowserLoginFacts =>
  facts('site.example', {
    login: true,
    passwordForm: kind === 'password',
    fields,
    step: { kind, fields },
  });
const SITE = facts('site.example');
const runner: LoginRecoveryPorts['act'] = async (_target, _op, work) => ({ ok: true, value: await work({} as never) });
const ask = { sessionId: 'f1', page: 'win', identity: 'work', from: 'site.example', origin: 'https://site.example' };

/** Pages shown in turn: each raise (the Vault typed it) moves to the next; the guide answers by `script`. */
function world(
  pages: BrowserLoginFacts[],
  script: (page: BrowserLoginFacts) => BrowserRecoveryAct,
  extra: Partial<LoginRecoveryPorts> = {},
) {
  const lifetime = new PageLifetime();
  let at = 0;
  const raised: { fields: { id: string; element: unknown }[] }[] = [];
  const nexts: BrowserLoginFacts[] = [];
  const seen: BrowserSeenStep[][] = [];
  const guide: BrowserIdentityGuide = {
    identityFor: async () => ({ none: true }),
    names: async () => [],
    beginSignIn: async () => ({ release: () => undefined, live: () => true }),
    signedIn: async () => true,
    signedBack: async () => undefined,
    seen: async a => void seen.push([...a.steps]),
    next: async a => {
      nexts.push(a.facts);
      return script(a.facts);
    },
  };
  const ports: LoginRecoveryPorts = {
    guide: () => guide,
    act: runner,
    browser: {
      pageLifetime: () => lifetime,
      status: async () => ({ state: 'running', pages: [{ id: 'win', identity: 'work' }] }) as never,
      actOnPage: async (_s, _k, _action, guard) => {
        const current = pages[Math.min(at, pages.length - 1)] as BrowserLoginFacts;
        const after = await guard?.({
          document: async () => String(at),
          origin: async () => 'https://site.example',
          host: async () => current.host,
          login: async () => current,
        });
        await after?.({ document: async () => String(at) });
        return {} as never;
      },
    },
    raise: async (_ferret, raise) => {
      raised.push(raise as never);
      at += 1;
      return { outcome: 'filled', settled: Promise.resolve('refused') };
    },
    sleep: async () => undefined,
    nowMs: () => 1000,
    profileOf: async () => 'work',
    ...extra,
  };
  const control: RecoveryControl = { guard: () => undefined, handOver: async () => undefined, lifetime };
  return {
    recovery: new LoginRecovery(ports),
    control,
    raised,
    nexts,
    seen,
    advance: () => {
      at += 1;
    },
  };
}

describe('the recovery acts on each step it reads', () => {
  it('should ask the card for exactly the boxes Accounts named, one step at a time, and tell the order read', async () => {
    const { recovery, control, raised, seen } = world([split(USER, 'username'), split(PASS, 'password'), SITE], page =>
      page.step === undefined
        ? { do: 'none' }
        : {
            do: 'raise',
            signIn: 'si_1',
            fields: page.fields,
          },
    );

    const result = await recovery.signIn(ask, control);

    expect(result.kind).toBe('signed-in');
    expect(raised.map(each => each.fields.map(field => field.id))).toEqual([['username'], ['password']]);
    expect(seen).toEqual([
      [
        { origin: 'https://site.example', kind: 'username' },
        { origin: 'https://site.example', kind: 'password' },
      ],
    ]);
  });

  it('should stop after step 1 when the page is the site again and the observer vouches, without asking for step 2', async () => {
    const { recovery, control, raised, nexts } = world([split(USER, 'username'), SITE], page =>
      page.fields.length > 0 ? { do: 'raise', signIn: 'si_1', fields: page.fields } : { do: 'raise', signIn: 'si_1' },
    );

    const result = await recovery.signIn(ask, control);

    expect(result.kind).toBe('signed-in');
    expect(raised).toHaveLength(1);
    // Accounts was asked about the login page (a probe and the first step) but never about the page after it.
    expect(nexts.every(each => each.fields.length > 0)).toBe(true);
  });

  it('should hand over and say the step and why when Accounts stops at a step', async () => {
    const { recovery, control, raised } = world([split(PASS, 'password')], () => ({
      do: 'hand-over',
      stop: { step: 'password', why: 'the account holds no password for this step' },
    }));

    const result = await recovery.signIn(ask, control);

    expect(result.kind).toBe('stopped');
    expect(result.say).toContain('at the password step, the account holds no password for this step');
    expect(result.say).toContain('handed to the owner');
    expect(raised).toEqual([]);
  });

  it('should not count a step it could not read in the order, and tell the order once', async () => {
    const unknown = facts('site.example', {
      login: true,
      passwordForm: true,
      fields: PASS,
      step: { kind: 'unknown', why: 'unclear-box' },
    });
    const { recovery, control, seen } = world([unknown], () => ({
      do: 'hand-over',
      stop: { step: 'unknown', why: 'a box is unclear' },
    }));

    await recovery.signIn(ask, control);

    expect(seen).toEqual([]);
  });

  it('should tell no order for a segment that gave the whole sign-in to the one request, and still tell the card road', async () => {
    const whole = {
      request: 'req-1',
      sentence: 'One request is open.',
      settled: Promise.resolve('refused' as const),
    };
    const press = world([split(USER, 'username')], () => ({ do: 'raise', signIn: 'si_1', whole: true }), {
      whole: async () => whole,
    });
    expect((await press.recovery.signIn(ask, press.control)).kind).toBe('waiting');
    expect(press.seen).toEqual([]);
    expect(press.raised).toEqual([]);

    // The same page when the whole sign-in cannot be opened: the card for this step is raised and the order read is told.
    const card = world(
      [split(USER, 'username')],
      page => ({ do: 'raise', signIn: 'si_1', whole: true, fields: page.fields }),
      { whole: async () => undefined },
    );
    await card.recovery.signIn(ask, card.control);
    expect(card.raised).toHaveLength(1);
    expect(card.seen).toEqual([[{ origin: 'https://site.example', kind: 'username' }]]);
  });

  it('should tell no order after the owner answered the one request either, when the recovery goes on', async () => {
    let advance = (): void => undefined;
    const press = world(
      [split(USER, 'username'), SITE],
      page => (page.step === undefined ? { do: 'none' } : { do: 'raise', signIn: 'si_1', whole: true }),
      {
        whole: async () => {
          advance();
          return { request: 'req-1', sentence: 'One request is open.', settled: Promise.resolve('answered' as const) };
        },
      },
    );
    advance = press.advance;
    let over: () => void = () => undefined;
    const ended = new Promise<void>(resolve => {
      over = resolve;
    });
    expect((await press.recovery.signIn(ask, press.control, async () => over())).kind).toBe('waiting');
    await ended;

    expect(press.seen).toEqual([]);
  });

  it('should keep a consent screen’s lines in the order it tells', async () => {
    const consent = facts('site.example', {
      login: true,
      step: { kind: 'consent', asks: ['read your email'], allow: '#allow' },
    });
    const { recovery, control, seen } = world([consent], () => ({
      do: 'hand-over',
      stop: { step: 'consent', why: 'x' },
    }));

    await recovery.signIn(ask, control);

    expect(seen).toEqual([[{ origin: 'https://site.example', kind: 'consent', asks: ['read your email'] }]]);
  });
});
