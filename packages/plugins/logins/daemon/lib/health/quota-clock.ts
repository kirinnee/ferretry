/**
 * THE QUOTA CLOCK: every login's number is read again about every 15 minutes, also while nobody works on it. The LAST group of the
 * one refresher pass (every minute), so there is no second timer.
 *
 * - Each pass takes the login whose number is oldest and asks its maker once (`CredentialStatusService.readByClock`: the door
 *   everybody's read goes through, one request in half a minute for each login). With more logins than minutes in the round it takes as many as the
 *   round needs, one after another, never together.
 * - A number younger than 15 minutes needs no read, whoever brought it: a working ferret's status line keeps its login out of this.
 * - IT NEVER RENEWS A KEY. A Claude login nobody used since its access key ran out is not asked about: its last number stays, with its age,
 *   until a ferret uses it, and the pages are told once when a new number is there. Codex logins are renewed by the first group.
 * - Not the terminal's own sign-in (`store: host`) and not a login that is switched off: `logins` leaves both out.
 * - A login that cannot be read at all (its file, its maker, a fault of ours) is left alone for a round, so it never keeps the others waiting.
 * - A maker that says "too often" (429) is left alone 15, 30, then 60 minutes, longer when it names a longer time, and the pass ends there.
 *   Never shorter than that: its login still has the oldest number, so a wait over by the next pass would end every pass at the same login.
 *
 * What it knows is in memory: after a restart the kept numbers (`state/logins/record.json`) say which login is due.
 */
import type { ClockRead } from '../credentials/credential-status.ts';
import type { RenewalGroup } from './health.ts';

const MINUTE_MS = 60_000;

/** How old a number may be before the clock reads it again. */
export const QUOTA_ROUND_MS = 15 * MINUTE_MS;

/** How long a maker that said "too often" is left alone at least: the first time, the second, and every one after. */
const TOO_OFTEN_WAITS_MS = [15 * MINUTE_MS, 30 * MINUTE_MS, 60 * MINUTE_MS] as const;

/** No answer of a maker holds a login longer than this. */
const LONGEST_WAIT_MS = 24 * 60 * MINUTE_MS;

export interface QuotaClockPorts {
  /** The logins the clock may ask about: held by Ferretry and not switched off. */
  logins(): Promise<readonly string[]>;
  /** When the login's newest number was read, by anybody; `undefined` when it was never read. */
  readAt(id: string): Promise<number | undefined>;
  read(id: string): Promise<ClockRead>;
  /** A login that could not be read while its key had run out has a new number: whoever shows it reads it again. */
  readAgain(id: string): void;
}

/** A login the clock leaves alone from `since` until `until`. The start is kept so a clock set back holds nothing. */
interface Hold {
  readonly since: number;
  readonly until: number;
}

export class QuotaClock implements RenewalGroup {
  readonly id = 'quota-clock';
  readonly #holds = new Map<string, Hold>();
  /** The logins passed over because their key has run out. */
  readonly #runOut = new Set<string>();
  /** How many times in a row each login's maker said "too often". */
  readonly #tooOften = new Map<string, number>();

  constructor(
    private readonly ports: QuotaClockPorts,
    private readonly clock: { nowMs(): number },
  ) {}

  async pass(signal: AbortSignal): Promise<void> {
    const ids = await this.ports.logins();
    for (const id of [...this.#holds.keys(), ...this.#runOut]) if (!ids.includes(id)) this.#forget(id);
    const due = await this.#due(ids);
    let left = Math.ceil(ids.length / (QUOTA_ROUND_MS / MINUTE_MS));
    for (const id of due) {
      if (left === 0 || signal.aborted) return;
      const answer = await this.ports.read(id).catch((): ClockRead => ({ kind: 'asked' }));
      // A login whose key has run out costs nothing and takes nobody's turn.
      if (answer.kind === 'run-out') this.#runOut.add(id);
      if (answer.kind === 'run-out' || answer.kind === 'not-asked') continue;
      left -= 1;
      if (answer.kind === 'asked') this.#backAgain(id);
      this.#hold(id, this.#waitAfter(id, answer));
      if (answer.kind === 'too-often') return;
    }
  }

  /** The logins whose number is older than a round, the oldest first; one never read is the oldest of all. */
  async #due(ids: readonly string[]): Promise<readonly string[]> {
    const now = this.clock.nowMs();
    const due: { readonly id: string; readonly readAt: number }[] = [];
    for (const id of ids) {
      const hold = this.#holds.get(id);
      if (hold !== undefined && now >= hold.since && now < hold.until) continue;
      const readAt = await this.#readAt(id);
      // A reading from the future (a clock set back) is no reason to wait.
      if (readAt <= now && now - readAt < QUOTA_ROUND_MS) {
        // Brought by a ferret at work, which renewed the key itself.
        this.#backAgain(id);
        continue;
      }
      due.push({ id, readAt: Math.min(readAt, now) });
    }
    return due.toSorted((a, b) => (a.readAt === b.readAt ? 0 : a.readAt - b.readAt)).map(login => login.id);
  }

  /** When its number was read; one never read, or whose time cannot be had, is the oldest of all. */
  async #readAt(id: string): Promise<number> {
    return (await this.ports.readAt(id).catch(() => undefined)) ?? Number.NEGATIVE_INFINITY;
  }

  #backAgain(id: string): void {
    if (this.#runOut.delete(id)) this.ports.readAgain(id);
  }

  #waitAfter(id: string, answer: Extract<ClockRead, { readonly kind: 'asked' | 'too-often' }>): number {
    if (answer.kind === 'asked') {
      this.#tooOften.delete(id);
      return QUOTA_ROUND_MS;
    }
    const before = this.#tooOften.get(id) ?? 0;
    this.#tooOften.set(id, before + 1);
    const step = TOO_OFTEN_WAITS_MS[Math.min(before, TOO_OFTEN_WAITS_MS.length - 1)] as number;
    return Math.min(Math.max(answer.retryAfterMs ?? 0, step), LONGEST_WAIT_MS);
  }

  #hold(id: string, waitMs: number): void {
    const since = this.clock.nowMs();
    this.#holds.set(id, { since, until: since + waitMs });
  }

  #forget(id: string): void {
    this.#holds.delete(id);
    this.#tooOften.delete(id);
    this.#runOut.delete(id);
  }
}
