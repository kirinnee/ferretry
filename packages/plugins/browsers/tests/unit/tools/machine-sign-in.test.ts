import { describe, it } from 'bun:test';
import should from 'should';
import type { BrowserIdentityGuide, BrowserLoginFacts } from '../../../contract/port.ts';
import { PageLifetime } from '../../../daemon/pages/lifetime.ts';
import { MACHINE_WINDOW, type MachineWindowPorts, machineSignIn } from '../../../daemon/tools/machine-window.ts';
import {
  LoginRecovery,
  type LoginRecoveryPorts,
  type Outcome,
  type RecoveryResult,
} from '../../../daemon/tools/recovery.ts';
import type { RecoveryControl } from '../../../daemon/tools/recovery-page.ts';

/**
 * THE MACHINE'S OWN SIGN-IN WINDOW (W1-14). Part one: the recovery reports HOW it ended (`signIn`), and only a fresh proof is
 * `signed-in`. Part two: the window (`machineSignIn`) opens its own page in the right profile, never touches the ferret's page,
 * and closes when the whole recovery is over. Pages, guide and ports are fakes; the real Chrome journey is the accounts
 * integration test.
 */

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
const FORM = facts('site.example', {
  passwordForm: true,
  login: true,
  fields: [{ selector: 'input', role: 'password' }],
});
const runner: LoginRecoveryPorts['act'] = async (_target, _op, work) => ({ ok: true, value: await work({} as never) });
const SITE = 'https://site.example';
const ask = { sessionId: 'f1', page: 'win', identity: 'work', from: 'site.example', origin: 'https://site.example' };

/** One page that shows a login form until the card is answered, then the site; the guide answers from what the page shows. */
function recoveryWorld(
  options: {
    signedIn?: boolean;
    refuse?: string;
    raise?: 'asked' | 'filled' | 'refused';
    alreadyIn?: boolean;
    /** The host the login form is on (the document the step acts in); the site's own by default. */
    formUrl?: string;
    /** The page's top-level origin as the browser says it; `null`: it cannot say. The site's own by default. */
    top?: string | null;
  } = {},
) {
  const lifetime = new PageLifetime();
  const turns: string[] = [];
  const raised: unknown[] = [];
  const since: number[] = [];
  let answered = options.alreadyIn === true;
  const guide: BrowserIdentityGuide = {
    identityFor: async () => ({ none: true }),
    names: async () => [],
    beginSignIn: async () => {
      turns.push('begin');
      return options.refuse === undefined
        ? { release: () => void turns.push('release'), live: () => true }
        : { refused: options.refuse };
    },
    signedIn: async a => {
      since.push(a.since);
      return options.signedIn !== false;
    },
    signedBack: async () => undefined,
    next: async a => (a.facts.passwordForm ? { do: 'raise', signIn: 'si_1' } : { do: 'none' }),
  };
  let settle: (outcome: Outcome) => void = () => undefined;
  const settled = new Promise<Outcome>(resolve => (settle = resolve));
  const ports: LoginRecoveryPorts = {
    guide: () => guide,
    act: runner,
    browser: {
      pageLifetime: () => lifetime,
      status: async () => ({ state: 'running', pages: [{ id: 'win', identity: 'work' }] }) as never,
      actOnPage: async (_s, _k, _action, guard) => {
        const form =
          options.formUrl === undefined ? FORM : { ...FORM, host: new URL(options.formUrl).host, url: options.formUrl };
        const current = answered ? facts('site.example') : form;
        const after = await guard?.({
          document: async () => String(answered),
          origin: async () => (options.top === null ? undefined : (options.top ?? 'https://site.example')),
          host: async () => current.host,
          login: async () => current,
        });
        await after?.({ document: async () => String(answered) });
        return {} as never;
      },
    },
    raise: async (_ferret, raise) => {
      raised.push(raise);
      const outcome = options.raise ?? 'filled';
      if (outcome !== 'asked') {
        answered = outcome === 'filled';
        return { outcome, settled: Promise.resolve('refused') };
      }
      return { outcome, settled, request: 'in_42' };
    },
    sleep: async () => undefined,
    nowMs: () => 1000,
    profileOf: async () => 'work',
  };
  const control: RecoveryControl = { guard: () => undefined, handOver: async () => undefined, lifetime };
  return {
    recovery: new LoginRecovery(ports),
    control,
    turns,
    since,
    raised,
    owner: (outcome: Outcome) => {
      answered = outcome === 'answered';
      settle(outcome);
    },
  };
}

describe('LoginRecovery.signIn: how a recovery ended', () => {
  it('should say SIGNED IN only on the identity observer proof since the run began, and release the turn and close once', async () => {
    const { recovery, control, turns, since } = recoveryWorld();
    let over = 0;
    const result = await recovery.signIn(ask, control, async () => {
      over += 1;
    });
    should(result.kind).equal('signed-in');
    should(since).eql([1000]);
    should(turns).eql(['begin', 'release']);
    should(over).equal(1);
  });

  it('should NOT say signed in when the wall is gone but the observer cannot vouch for it', async () => {
    const { recovery, control } = recoveryWorld({ signedIn: false });
    const result = await recovery.signIn(ask, control);
    should(result.kind).equal('stopped');
    should(result.say).containEql('could not confirm');
  });

  it('should answer NOTHING (it proves nothing) and close, with no turn taken, when no login is showing', async () => {
    const { recovery, control, turns } = recoveryWorld({ alreadyIn: true });
    let over = 0;
    const result = await recovery.signIn(ask, control, async () => {
      over += 1;
    });
    should(result).eql({ kind: 'nothing', say: undefined });
    should(over).equal(1);
    should(turns).eql([]);
  });

  it('should say WAITING with the request id while the owner has the card, and close only once it settles', async () => {
    const { recovery, control, turns, owner } = recoveryWorld({ raise: 'asked' });
    let over = 0;
    const result: RecoveryResult = await recovery.signIn(ask, control, async () => {
      over += 1;
    });
    should(result).match({ kind: 'waiting', request: 'in_42' });
    should(over).equal(0);
    should(turns).eql(['begin']);
    owner('answered');
    for (let tries = 0; tries < 50 && over === 0; tries += 1) await new Promise(resolve => setTimeout(resolve, 5));
    should(over).equal(1);
    should(turns).eql(['begin', 'release']);
  });

  it('should close and release when the owner REFUSES, and never go on', async () => {
    const { recovery, control, turns, owner } = recoveryWorld({ raise: 'asked' });
    let over = 0;
    await recovery.signIn(ask, control, async () => {
      over += 1;
    });
    owner('refused');
    for (let tries = 0; tries < 50 && over === 0; tries += 1) await new Promise(resolve => setTimeout(resolve, 5));
    should(over).equal(1);
    should(turns).eql(['begin', 'release']);
  });

  it('should say STOPPED with the sentence when another sign-in holds the profile too long, and close', async () => {
    const { recovery, control } = recoveryWorld({ refuse: 'This sign-in waited behind another one.' });
    let over = 0;
    const result = await recovery.signIn(ask, control, async () => {
      over += 1;
    });
    should(result).match({ kind: 'stopped', say: 'This sign-in waited behind another one.' });
    should(over).equal(1);
  });

  it('should STOP, raise nothing and never say signed in when the step would raise a sign-in the owner did NOT clear', async () => {
    const { recovery, control, raised, turns } = recoveryWorld();
    let over = 0;
    const result = await recovery.signIn(
      { ...ask, cleared: { signIn: 'si_2', nodes: ['si_2'], hosts: { si_2: [SITE] } } },
      control,
      async () => {
        over += 1;
      },
    );
    should(result.kind).equal('stopped');
    should(result.say).containEql('not one the owner allowed');
    should(raised).eql([]);
    should(over).equal(1);
    should(turns).eql(['begin', 'release']);
  });

  it('should go on and raise when the step is a sign-in on the cleared chain (the target or a provider)', async () => {
    const { recovery, control, raised } = recoveryWorld();
    const cleared = { signIn: 'si_9', nodes: ['si_9', 'si_1'], hosts: { si_9: [SITE], si_1: [SITE] } };
    const result = await recovery.signIn({ ...ask, cleared }, control);
    should(result.kind).equal('signed-in');
    should(raised).have.length(1);
  });

  it('should keep `recover` exactly what it was: the line, and nothing for a page with no wall', async () => {
    const { recovery, control } = recoveryWorld();
    should(await recovery.recover(ask, control)).containEql('signed back in');
  });
});

describe('LoginRecovery.signIn: a step runs only on the exact host its recipe is bound to (W1-15)', () => {
  const bound = (...hosts: string[]) => ({
    ...ask,
    cleared: { signIn: 'si_1', nodes: ['si_1'], hosts: { si_1: hosts } },
  });
  const stoppedAt = async (host: string, world = recoveryWorld(), cleared = bound(SITE)) => {
    const result = await world.recovery.signIn(cleared, world.control);
    should(result.kind).equal('stopped');
    should(result.say).equal(`unexpected host ${host}`);
    should(world.raised).eql([]);
    should(world.turns).eql(['begin', 'release']);
  };

  it('should run the step when the page and the document are on the listed origin', async () => {
    const { recovery, control, raised } = recoveryWorld();
    should((await recovery.signIn(bound(SITE), control)).kind).equal('signed-in');
    should(raised).have.length(1);
  });

  it('should STOP and raise nothing after a redirect to a host the recipe does not list', async () => {
    await stoppedAt(
      'evil.example',
      recoveryWorld({ formUrl: 'https://evil.example/login', top: 'https://evil.example' }),
    );
  });

  it('should STOP on a subdomain, a look-alike and another port: no parent-domain or wildcard match', async () => {
    for (const url of [
      'https://login.site.example/x',
      'https://site.example.evil.test/x',
      'https://site.example:8443/x',
    ])
      await stoppedAt(new URL(url).host, recoveryWorld({ formUrl: url, top: new URL(url).origin }));
  });

  it('should STOP on the same host over another scheme, and raise nothing', async () => {
    const world = recoveryWorld({ formUrl: 'http://site.example/x', top: 'http://site.example' });
    const result = await world.recovery.signIn(bound(SITE), world.control);
    should(result.kind).equal('stopped');
    should(world.raised).eql([]);
  });

  it("should STOP when the document the step acts in is not the listed origin though the page's top-level origin is", async () => {
    await stoppedAt('frame.example', recoveryWorld({ formUrl: 'https://frame.example/login' }));
  });

  it('should STOP when the document is on the listed origin but the top-level origin is not', async () => {
    await stoppedAt('top.example', recoveryWorld({ top: 'https://top.example' }));
  });

  it('should STOP when the browser cannot say the top-level origin: an origin nobody told is never a listed one', async () => {
    await stoppedAt('site.example', recoveryWorld({ top: null }));
  });

  it('should STOP when the recipe is bound to no host (it needs approval): never widened to the site it is on', async () => {
    await stoppedAt('site.example', recoveryWorld(), bound());
  });

  it("should run a raised sign-in only on THAT sign-in's hosts, not on the other nodes' of the chain", async () => {
    const world = recoveryWorld();
    const cleared = {
      signIn: 'si_9',
      nodes: ['si_9', 'si_1'],
      hosts: { si_9: [SITE], si_1: ['https://accounts.example'] },
    };
    await stoppedAt('site.example', world, { ...ask, cleared });
  });
});

describe('machineSignIn: the machine opens its OWN window', () => {
  function window(result: RecoveryResult | Error, over: Partial<MachineWindowPorts> = {}) {
    const calls = { open: [] as unknown[], close: [] as string[], control: [] as string[], asks: [] as unknown[] };
    const ports: MachineWindowPorts = {
      allowed: async () => true,
      open: async a => {
        calls.open.push(a);
        return { id: 'machine-page', lifetime: undefined };
      },
      close: async (_ferret, page) => void calls.close.push(page),
      control: (ferret, page) => {
        calls.control.push(`${ferret}:${page}`);
        return { guard: () => undefined, handOver: async () => undefined, lifetime: undefined };
      },
      recovery: {
        signIn: async (a, _control, closed) => {
          calls.asks.push(a);
          if (result instanceof Error) throw result;
          await closed?.();
          return result;
        },
      },
      ...over,
    };
    return { ports, calls };
  }
  const call = {
    ferret: 'f1',
    profile: 'work',
    host: 'site.example',
    cleared: { signIn: 'si_1', nodes: ['si_1'], hosts: { si_1: [SITE] } },
  };

  it('should open its own page in the named profile at the host, run the recovery on THAT page, and close it', async () => {
    const { ports, calls } = window({ kind: 'signed-in', say: 'ok' });
    should(await machineSignIn(ports, call)).eql({ status: 'signed-in' });
    should(calls.open).eql([{ ferret: 'f1', identity: 'work', url: 'https://site.example/' }]);
    should(calls.asks).eql([
      {
        sessionId: 'f1',
        page: 'machine-page',
        identity: 'work',
        from: 'site.example',
        origin: 'https://site.example',
        cleared: call.cleared,
      },
    ]);
    should(calls.control).eql(['f1:machine-page']);
    should(calls.close).eql(['machine-page']);
  });

  it("should never use the ferret's own page: the only page the recovery is asked about is the one the machine opened", async () => {
    const { ports, calls } = window({ kind: 'signed-in', say: undefined });
    await machineSignIn(ports, call);
    should(JSON.stringify(calls.asks)).not.containEql('ferret-page');
    should(MACHINE_WINDOW).equal('machine-sign-in');
  });

  it('should answer waiting with the request id, and stopped with the recovery words', async () => {
    should(await machineSignIn(window({ kind: 'waiting', say: 's', request: 'in_9' }).ports, call)).eql({
      status: 'waiting',
      request: 'in_9',
    });
    should(await machineSignIn(window({ kind: 'stopped', say: 'Handed to the owner.' }).ports, call)).eql({
      status: 'stopped',
      why: 'Handed to the owner.',
    });
  });

  it('should NOT call it signed in when no login was showing (nothing proves it)', async () => {
    const answer = await machineSignIn(window({ kind: 'nothing', say: undefined }).ports, call);
    should(answer).match({ status: 'stopped' });
    should((answer as { why: string }).why).containEql('cannot confirm');
  });

  it('should open nothing when the owner has Browsers off, and when the host is not a host', async () => {
    const off = window({ kind: 'signed-in', say: undefined }, { allowed: async () => false });
    should(await machineSignIn(off.ports, call)).match({ status: 'stopped' });
    should(off.calls.open).eql([]);
    const bad = window({ kind: 'signed-in', say: undefined });
    should(await machineSignIn(bad.ports, { ...call, host: 'a b/../c' })).match({ status: 'stopped' });
    should(bad.calls.open).eql([]);
  });

  it('should stop (and close its page) when the recovery throws, saying nothing of what threw', async () => {
    const { ports, calls } = window(new Error('page said FAKE-PASSWORD-7c2e91'));
    const answer = await machineSignIn(ports, call);
    should(answer).match({ status: 'stopped' });
    should(JSON.stringify(answer)).not.containEql('FAKE-PASSWORD');
    should(calls.close).eql(['machine-page']);
  });

  it('should stop when the browser opens no page or throws on open', async () => {
    const none = window({ kind: 'signed-in', say: undefined }, { open: async () => undefined });
    should(await machineSignIn(none.ports, call)).match({ status: 'stopped' });
    const boom = window(
      { kind: 'signed-in', say: undefined },
      {
        open: async () => {
          throw new Error('x');
        },
      },
    );
    should(await machineSignIn(boom.ports, call)).match({ status: 'stopped' });
  });
});
