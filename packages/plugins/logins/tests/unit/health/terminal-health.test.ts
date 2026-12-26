/**
 * The terminal's own Claude sign-in (`store: host`) in the login health job: a look of its own, read only, for the MARK.
 * ENDED only when the file proves it and the same proof stood at an earlier look a minute ago; an unsure look condemns and clears
 * nothing; a good file clears the mark by itself; and nothing is ever renewed, refreshed, written, leased or asked ahead.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { fixedClock } from '@ferretry/kernel/testing';
import type { LoginHealthState } from '../../../contract/index.ts';
import {
  type HealthLogin,
  type HealthReading,
  LoginHealth,
  type LoginHealthPorts,
  TERMINAL_LOOKS_APART_MS,
  type TerminalLook,
} from '../../../daemon/lib/health/health.ts';
import { RefreshLeases } from '../../../daemon/lib/health/refresh-leases.ts';

const TERMINAL: HealthLogin = { id: 'mine', harness: 'claude' };
const OWNED: HealthLogin = { id: 'claude-4', harness: 'claude' };
const dead = (proof = 'p1'): TerminalLook => ({ kind: 'ended', reason: 'refresh_expired', proof });
const alive: TerminalLook = { kind: 'alive' };
const unsure: TerminalLook = { kind: 'unknown' };
const unseen: TerminalLook = { kind: 'unseen' };

function world(
  options: { readonly terminal?: readonly HealthLogin[] | 'throws'; readonly owned?: readonly HealthLogin[] } = {},
) {
  const clock = fixedClock('2026-12-25T20:00:00.000Z');
  let look: TerminalLook = alive;
  const calls: string[] = [];
  const marks: string[] = [];
  const saved: LoginHealthState['logins'][] = [];
  const changed: string[] = [];
  const preset: LoginHealthState['logins'] = {};
  const terminalLogins = options.terminal ?? [TERMINAL];
  const ports: LoginHealthPorts = {
    logins: async () => {
      calls.push('logins');
      return options.owned ?? [];
    },
    read: async id => {
      calls.push(`read:${id}`);
      return { observation: { kind: 'alive' } } satisfies HealthReading;
    },
    liveFerrets: async id => {
      calls.push(`live:${id}`);
      return 0;
    },
    find: async id => ({ id, harness: 'claude', owned: false }),
    refresh: async id => {
      calls.push(`refresh:${id}`);
      return 'unchanged';
    },
    terminal: {
      logins: async () => {
        if (terminalLogins === 'throws') throw new Error('the catalog did not answer');
        return terminalLogins;
      },
      look: async () => look,
    },
    marks: {
      ended: async (id, signIn, reason) => {
        marks.push(`ended:${id}:${String(signIn)}:${reason}`);
      },
      restored: async (id, signIn) => {
        marks.push(`restored:${id}:${String(signIn)}`);
      },
    },
    store: {
      load: async () => preset,
      save: async state => {
        saved.push(state);
      },
    },
    changed: id => changed.push(id),
    warn: () => undefined,
  };
  const health = new LoginHealth(ports, { clock, leases: new RefreshLeases(clock) });
  const pass = async (): Promise<void> => {
    await health.pass(new AbortController().signal);
    await health.settled();
    await clock.advance(1);
  };
  return {
    health,
    clock,
    calls,
    marks,
    saved,
    changed,
    preset,
    pass,
    see: (next: TerminalLook) => {
      look = next;
    },
    wait: async (ms: number) => await clock.advance(ms),
  };
}

describe('the terminal sign-in is marked ended only on proof, seen twice a minute apart', () => {
  it('one proving look marks nothing; the same proof a minute later marks it, once, and the row says so', async () => {
    const w = world();
    w.see(dead());
    await w.pass();
    should(w.marks).eql([]);
    should(w.health.peek('mine')?.ended).equal(undefined);
    await w.wait(TERMINAL_LOOKS_APART_MS - 1_000);
    await w.pass();
    should(w.marks).eql([]);
    await w.wait(1_000);
    await w.pass();
    should(w.marks).eql(['ended:mine:0:refresh_expired']);
    should(w.health.peek('mine')?.ended?.reason).equal('refresh_expired');
    should(w.changed).containEql('mine');
  });

  it('a second look with ANOTHER proof starts over; an unsure look between breaks the run', async () => {
    const w = world();
    w.see(dead('p1'));
    await w.pass();
    await w.wait(TERMINAL_LOOKS_APART_MS);
    w.see(dead('p2'));
    await w.pass();
    should(w.marks).eql([]);
    w.see(unsure);
    await w.wait(TERMINAL_LOOKS_APART_MS);
    await w.pass();
    w.see(dead('p2'));
    await w.wait(TERMINAL_LOOKS_APART_MS);
    await w.pass();
    should(w.marks).eql([]);
    await w.wait(TERMINAL_LOOKS_APART_MS);
    await w.pass();
    should(w.marks).eql(['ended:mine:0:refresh_expired']);
  });

  it('an unsure look (absent, half written, unreadable, no reader) marks nothing and stores nothing', async () => {
    const w = world();
    w.see(unsure);
    for (let round = 0; round < 3; round += 1) {
      await w.pass();
      await w.wait(TERMINAL_LOOKS_APART_MS);
    }
    should(w.marks).eql([]);
    should(w.saved).eql([]);
    should(w.health.peek('mine')).equal(undefined);
  });

  it('a good file clears the mark by itself: the counter moves up and Ferrets is told it is restored', async () => {
    const w = world();
    w.see(dead());
    await w.pass();
    await w.wait(TERMINAL_LOOKS_APART_MS);
    await w.pass();
    should(w.health.peek('mine')?.ended).not.equal(undefined);
    w.see(alive);
    await w.wait(TERMINAL_LOOKS_APART_MS);
    await w.pass();
    should(w.marks.at(-1)).equal('restored:mine:1');
    should(w.health.peek('mine')?.ended).equal(undefined);
  });

  it('an unsure look while it is marked leaves the mark standing (and says it again), never clears it', async () => {
    const w = world();
    w.see(dead());
    await w.pass();
    await w.wait(TERMINAL_LOOKS_APART_MS);
    await w.pass();
    w.see(unsure);
    await w.wait(TERMINAL_LOOKS_APART_MS);
    await w.pass();
    should(w.health.peek('mine')?.ended?.reason).equal('refresh_expired');
    should(w.marks.filter(mark => mark.startsWith('restored'))).eql([]);
  });

  it('a login that was never marked and reads good is not stored at all', async () => {
    const w = world();
    w.see(alive);
    await w.pass();
    await w.pass();
    should(w.saved).eql([]);
    should(w.marks).eql([]);
  });
});

describe('the terminal sign-in is never renewed, refreshed, read as an owned login or asked about ahead', () => {
  it('through every look and mark: no refresh, no owned read, no live-ferret count, no expiry to ask ahead about', async () => {
    const w = world();
    for (const look of [alive, dead(), dead(), alive]) {
      w.see(look);
      await w.pass();
      await w.wait(TERMINAL_LOOKS_APART_MS);
    }
    should(w.calls.filter(call => call !== 'logins')).eql([]);
    should(await w.health.needsYouSoon()).eql([]);
    should(w.health.refreshing.size).equal(0);
  });

  it('a renew-now on it is refused as not owned', async () => {
    const w = world();
    const answer = await w.health.renewNow('mine', 'someone');
    should(answer.outcome).equal('refused');
  });
});

describe('a machine where the file cannot say (macOS: the real sign-in is in the keychain)', () => {
  it('never marks: an old dead file seen at look after look, a minute apart, marks nothing, stores nothing, tells nobody', async () => {
    const w = world();
    w.see(unseen);
    for (let round = 0; round < 4; round += 1) {
      await w.pass();
      await w.wait(TERMINAL_LOOKS_APART_MS);
    }
    should(w.marks).eql([]);
    should(w.saved).eql([]);
    should(w.changed).eql([]);
    should(w.health.peek('mine')).equal(undefined);
  });

  it('a mark that stands from before (a home carried over) is cleared there: it could never be proved here', async () => {
    const w = world();
    w.preset.mine = { signIn: 2, alive: false, ended: { signIn: 2, reason: 'refresh_expired', since: 1 } };
    w.see(unseen);
    await w.pass();
    should(w.health.peek('mine')?.ended).equal(undefined);
    should(w.marks.at(-1)).equal('restored:mine:3');
  });
});

describe('a terminal list that cannot be had judges nothing removed', () => {
  it('a marked terminal login stays marked while the catalog does not answer', async () => {
    const w = world({ terminal: 'throws' });
    w.preset.mine = { signIn: 0, alive: false, ended: { signIn: 0, reason: 'refresh_expired', since: 1 } };
    await w.pass();
    should(w.health.peek('mine')?.ended?.reason).equal('refresh_expired');
    should(w.health.peek('mine')?.signInCounter).equal(0);
  });

  it('a terminal login that is gone from the catalog is a removed login: its counter moves up and the mark goes', async () => {
    const w = world({ terminal: [] });
    w.preset.mine = { signIn: 2, alive: true };
    await w.pass();
    should(w.health.peek('mine')?.signInCounter).equal(3);
  });
});

describe('owned logins keep their own way beside it', () => {
  it('an owned login is read and a terminal one is looked at, each its own way', async () => {
    const w = world({ owned: [OWNED] });
    w.see(alive);
    await w.pass();
    should(w.calls).containEql('read:claude-4');
    should(w.calls).not.containEql('read:mine');
  });
});
