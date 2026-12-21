/**
 * THE STRAY-LOGIN CATCHER (Warden › Limits, case 16 "Refresher missed one"): a ferret sits on a login failure the refresher
 * did not renew ahead. The Warden asks Logins to renew NOW, once, and only when the login was renewed tells the ferret to
 * retry its last step, once.
 *
 *   once per        (ferret, login, sign-in counter): a second failure on the same sign-in is neither renewed nor told again
 *   renewed         one word to the ferret through the Mailbox, held back while a person has its screen
 *   anything else   no word and no ask: the ferret's Why line says what is true, and Logins' own request is the only one
 *
 * It never tells the owner, never raises an ask, never presses a key and never reads or touches a credential: all it holds
 * of a login is its name, its sign-in counter and the one-word answer of the renewal.
 */

import { endKey } from './auto-move.ts';
import type { MachineMembersStore } from './machine-notices.ts';

/** A ferret showing a login failure now, and the login it runs on. */
export interface StraySignal {
  readonly ferret: string;
  readonly login: string;
  readonly signIn: number;
}

/** What the Why line says of a failure that was not put right. */
export type StrayWhy = 'login_waiting' | 'login_lapsed' | 'login_ended';

/** The one word typed to a ferret whose login was renewed. */
export const STRAY_RETRY_MESSAGE = (login: string): string =>
  `Your login ${login} was renewed. Retry your last step once.`;

/**
 * Where one (ferret, login, sign-in) stands: `renewing` is written before the renewal is asked for, so a daemon that died in
 * between never asks twice; `owed` is a renewal whose word is not sent yet; `done` is finished with.
 */
type StrayPhase = 'renewing' | 'owed' | 'done' | 'waiting' | 'ended' | 'lapsed';

/** What to do with a failure, from what is remembered of it. */
export const strayStep = (phase: string | undefined): 'renew' | 'tell' | 'rest' =>
  phase === undefined ? 'renew' : phase === 'owed' ? 'tell' : 'rest';

/** What a renewal's answer leaves behind. An answer this Warden does not know is not a renewal. */
export function strayPhaseOf(outcome: string): StrayPhase {
  if (outcome === 'renewed') return 'owed';
  if (outcome === 'needs_you') return 'waiting';
  if (outcome === 'ended') return 'ended';
  return 'lapsed';
}

export function strayWhy(phase: string | undefined): StrayWhy | undefined {
  if (phase === 'waiting') return 'login_waiting';
  if (phase === 'ended') return 'login_ended';
  return phase === 'lapsed' || phase === 'renewing' ? 'login_lapsed' : undefined;
}

export interface StrayLoginPorts {
  /** Whether the Warden is on, and whether the owner lets it nudge a ferret alone. */
  allowed(): Promise<{ readonly enabled: boolean; readonly mayNudge: boolean }>;
  /** The machine is under load: everything waits for a later look. */
  paused(): boolean;
  /** Logins' renew-now, answering its outcome word; absent when Logins offers none, and then nothing is done. */
  renewer(): ((login: string, reporter: string) => Promise<string>) | undefined;
  /** The live ferrets showing a login failure now. */
  failing(): Promise<readonly StraySignal[]>;
  /** Every ferret on the roster, or `undefined` while the roster is not whole. */
  known(): Promise<ReadonlySet<string> | undefined>;
  live(ferret: string): Promise<boolean>;
  /** Why a person's hands are on it, or `undefined`; a check that could not be made answers a reason. */
  held(ferret: string): Promise<string | undefined>;
  tell(ferret: string, message: string, sendId: string): Promise<void>;
  /** The line for the owner's Activity list: the word was sent, or could not be. */
  noted(ferret: string, outcome: 'done' | 'failed'): Promise<void>;
  readonly memory: MachineMembersStore;
  record(type: string, data: Readonly<Record<string, string>>): void;
}

type Rows = Map<string, string>;

export class WardenStrayLogins {
  private whys: ReadonlyMap<string, StrayWhy> = new Map();

  constructor(private readonly ports: StrayLoginPorts) {}

  /** What the ferret's Why line says about its login, from the last look. */
  why(ferret: string): StrayWhy | undefined {
    return this.whys.get(ferret);
  }

  async look(): Promise<void> {
    const renew = this.ports.renewer();
    if (renew === undefined) {
      this.whys = new Map();
      return;
    }
    const allowed = await this.ports.allowed();
    if (!allowed.enabled) {
      this.whys = new Map();
      return;
    }
    if (this.ports.paused()) return;
    const signals = await this.ports.failing();
    const held = await this.ports.memory.read();
    const rows: Rows = new Map(Object.entries(held).map(([key, value]) => [key, value[0] ?? 'done']));
    await this.forgetGone(rows);
    await this.renewNew(rows, signals, renew);
    await this.tellOwed(rows, allowed.mayNudge);
    this.whys = new Map(
      signals.flatMap(signal => {
        const why = strayWhy(rows.get(endKey(signal.ferret, signal.login, signal.signIn)));
        return why === undefined ? [] : [[signal.ferret, why] as const];
      }),
    );
  }

  private async save(rows: Rows): Promise<void> {
    await this.ports.memory.write(Object.fromEntries([...rows].map(([key, phase]) => [key, [phase]])));
  }

  private async forgetGone(rows: Rows): Promise<void> {
    const known = await this.ports.known();
    if (known === undefined) return;
    const gone = [...rows.keys()].filter(key => !known.has(key.split('|')[0] ?? ''));
    for (const key of gone) rows.delete(key);
    if (gone.length > 0) await this.save(rows);
  }

  /** One renewal per login and sign-in, whoever failed on it: its answer is every one of theirs. */
  private async renewNew(
    rows: Rows,
    signals: readonly StraySignal[],
    renew: (login: string, reporter: string) => Promise<string>,
  ): Promise<void> {
    const fresh = signals.filter(
      signal => strayStep(rows.get(endKey(signal.ferret, signal.login, signal.signIn))) === 'renew',
    );
    const groups = Map.groupBy(fresh, signal => `${signal.login}|${String(signal.signIn)}`);
    for (const group of groups.values()) {
      const [first] = group as [StraySignal, ...StraySignal[]];
      const keys = group.map(signal => {
        const older = `${signal.ferret}|${signal.login}|`;
        for (const key of [...rows.keys()]) if (key.startsWith(older)) rows.delete(key);
        const key = endKey(signal.ferret, signal.login, signal.signIn);
        rows.set(key, 'renewing');
        return key;
      });
      await this.save(rows);
      const outcome = await renew(first.login, first.ferret).catch(() => 'failed');
      for (const key of keys) rows.set(key, strayPhaseOf(outcome));
      await this.save(rows);
      this.ports.record('warden.stray_login', { login: first.login, ferret: first.ferret, outcome });
    }
  }

  private async tellOwed(rows: Rows, mayNudge: boolean): Promise<void> {
    for (const [key, phase] of [...rows]) {
      if (strayStep(phase) !== 'tell') continue;
      const [ferret = '', login = ''] = key.split('|');
      const speak = mayNudge && (await this.ports.live(ferret));
      // A person has its screen: the word stays owed until they let go.
      if (speak && (await this.ports.held(ferret)) !== undefined) continue;
      // Written first: a word whose fate is unknown is never typed a second time.
      rows.set(key, 'done');
      await this.save(rows);
      if (!speak) continue;
      const sent = await this.ports
        .tell(ferret, STRAY_RETRY_MESSAGE(login), `warden-stray:${key}`)
        .then(() => true)
        .catch(() => false);
      await this.ports.noted(ferret, sent ? 'done' : 'failed');
    }
  }
}
