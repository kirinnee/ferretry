import { findAll } from '../../daemon/ask-reads.ts';
import { LEAVE_HERE, proposalOfKey } from '../../daemon/lib/move-proposal.ts';
import type { AsksApiV2, AskRef } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';

/** One machine's asks as the Warden sees them (caller `warden`), with the store so a test can speak as another caller. */
export function wardenAsks(): { readonly store: StubAsksV2Store; readonly asks: AsksApiV2 } {
  const store = new StubAsksV2Store();
  // The stub stamps asks from 2026-12-08; these tests' clocks start 2026-11-07, so a question must not come from the future.
  store.clock = -31 * 24 * 60 * 60;
  return { store, asks: store.view('warden') };
}

/** Just the Warden's view, for a test that only hands it over. */
export const fakeAsks = (): AsksApiV2 => wardenAsks().asks;

/** The same Asks, except every raise is refused with `message` (a full board, Asks off). */
export function refusingRaises(
  real: AsksApiV2,
  message: string,
  attempted: (raiseKey: string) => void = () => {},
): AsksApiV2 {
  return new Proxy(real, {
    get: (target, property) => {
      if (property === 'raise')
        return async (_input: unknown, meta: { readonly raiseKey?: string }) => {
          attempted(String(meta.raiseKey));
          throw new Error(message);
        };
      const value = Reflect.get(target, property) as unknown;
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/** A ferret asks the owner a question nobody has answered: the one trouble Ferrets and Asks can show together. */
export async function askQuestion(store: StubAsksV2Store, ferret: string): Promise<void> {
  await store
    .view(ferret)
    .raise(
      { kind: 'yesno', title: 'Ship it?', why: 'it needs a decision', raisedBy: 'agent', from: ferret },
      { requestId: `${ferret}-q` },
    );
}

/** The daemon's notices standing open, by raise key. */
export async function daemonNotices(
  asks: AsksApiV2,
): Promise<readonly { readonly key: string; readonly title: string; readonly id: string }[]> {
  const open = (await findAll(asks, { in: 'machine', state: ['open'] })).filter(ask => ask.raisedBy === 'daemon');
  return await Promise.all(
    open.map(async ask => ({ key: String((await asks.show(ask.id))?.raiseKey), title: ask.title, id: ask.id })),
  );
}

/** The same Asks, except it cannot be read. */
export const refusingFinds = (real: AsksApiV2): AsksApiV2 =>
  new Proxy(real, {
    get: (target, property) => {
      if (property === 'find') return async () => await Promise.reject(new Error('down'));
      const value = Reflect.get(target, property) as unknown;
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });

/**
 * The move question as a person answers it: the plain yes or no, or the choice card with the logins in it (a Yes picks the login the question is
 * about, the best one; a No is "Leave it here"). One helper so a rig does not care which of the two the Warden drew.
 */
export const moveAnswer = async (
  asks: AsksApiV2,
  ref: AskRef,
  yes: boolean,
): Promise<{ readonly effect: 'approve' | 'reject' | 'choose'; readonly choice?: string }> => {
  const shown = await asks.show(ref);
  if (shown?.type !== 'choice') return { effect: yes ? 'approve' : 'reject' };
  if (!yes) return { effect: 'choose', choice: LEAVE_HERE };
  const best = proposalOfKey(shown.raiseKey)?.to;
  if (best === undefined) throw new Error('the move card names no login');
  return { effect: 'choose', choice: best };
};
