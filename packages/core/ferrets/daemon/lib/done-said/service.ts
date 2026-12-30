import { type Instant, instantFromEpochMs } from '@ferretry/std';
import type { DoneSaid, PendingFacts } from '../../../contract/index.ts';
import type { ScreenFact } from '../over/judge.ts';

/** The longest a done waits for its turn to end: long enough to read a refusal and put it right, never for ever. */
export const DONE_LIMIT_MS = 10 * 60_000;
/** How long after a turn's end report the pane is given to stand at its prompt before the report is taken for a turn that goes on. */
export const DONE_PROMPT_MS = 3_000;
/** The pause between two looks at the pane inside {@link DONE_PROMPT_MS}. */
const LOOK_EVERY_MS = 250;
/** How long after the done an idle ferret without a report is looked at: its own command is over by then. */
const DONE_IDLE_MS = 5_000;
/** After a stop that failed: how long until it is tried again. */
const TRY_AGAIN_MS = 30_000;

/** What the done needs to know of a live ferret; `undefined` for one that is stopped or not held. */
export interface DoneFerret {
  readonly launch: number;
  readonly idle: boolean;
}

export interface DoneSaidPorts {
  nowMs(): number;
  sleep(ms: number): Promise<void>;
  live(ferret: string): DoneFerret | undefined;
  /** Whether it has a pane that can be looked at. Without one no turn's end is ever seen, so there is nothing to wait for. */
  watched(ferret: string): boolean;
  /** Names what it started so far, for its stop: after the turn its shell is gone, and what that put in the background hangs below nobody. */
  noteStarted(ferret: string): Promise<void>;
  /** Every live ferret, for the one read of the files after a start of the daemon. */
  everyLive(): readonly string[];
  read(ferret: string): Promise<DoneSaid | undefined>;
  write(ferret: string, said: DoneSaid): Promise<void>;
  remove(ferret: string): Promise<void>;
  /** What the pane shows now (`over/screen.ts`). */
  screen(ferret: string): Promise<ScreenFact>;
  /** Whether the harness's own log says that a turn runs; `false` for one that keeps none it can be asked of. */
  turnRuns(ferret: string): Promise<boolean>;
  /** What the Mailbox still has to type, and when the owner and anybody else last wrote. */
  pending(ferret: string): Promise<PendingFacts>;
  /**
   * Retires the ferret: `stands` is asked INSIDE the ferret's own queue (the one a message is typed on), right before anything
   * is written or stopped, so nobody types between the look and the stop. `false`: it did not stand, and nothing was done.
   */
  finish(ferret: string, message: string | undefined, reason: string, stands: () => Promise<boolean>): Promise<boolean>;
  /**
   * Shows that a done stands, as declared work the whole program knows already: the ferret's row says why it still runs, and nobody
   * asks or nudges it. `false` takes that away again. Never called while {@link finish} runs: both take the ferret's signal lock.
   */
  show(ferret: string, stands: boolean): Promise<void>;
  history(ferret: string, type: string, data: Readonly<Record<string, unknown>>): Promise<void>;
  warn(message: string): void;
}

/** Why a look is made: the harness reported a turn's end, the ferret was seen at rest, or the last limit has passed. */
type Why = 'turn-end' | 'at-rest' | 'limit';

const REASONS: Readonly<Record<Why, string>> = {
  'turn-end': 'completion',
  'at-rest': 'completion',
  limit: 'completion: ten minutes after it said done its turn was still not over',
};

const iso = (ms: number): Instant => instantFromEpochMs(ms);
const after = (instant: string | undefined, ms: number): boolean => instant !== undefined && Date.parse(instant) > ms;

/**
 * A DONE IS TAKEN AT ONCE AND CARRIED OUT WHEN THE TURN IS OVER. Stopped inside the very command that said done, a ferret never
 * read what that command, or one beside it, answered: a refused agenda item was lost with nobody to say so.
 *
 * It counts for the launch it was said in. THE OWNER'S OWN WORDS after it take it back (a message of theirs that waits in the
 * queue does not start a stopped ferret, so it is looked at before the stop); a ferret's letter never does, or a ferret in a
 * busy pack would never end; only the last limit leaves a ferret alone that is still at work it was handed about then or later. Declaring
 * a wait, long work or a question takes it back too. A stop by anybody wins as always.
 */
export class DoneSaidService {
  readonly #kept = new Map<string, DoneSaid>();
  readonly #trying = new Set<string>();
  readonly #notBefore = new Map<string, number>();
  #loaded: Promise<void> | undefined;

  constructor(private readonly ports: DoneSaidPorts) {}

  /** Keeps the ferret's done; `false` when it is not live or not watched, or the done could not be written: the caller ends it at once. */
  async keep(ferret: string, message: string | undefined): Promise<boolean> {
    await this.#load();
    const live = this.ports.live(ferret);
    if (live === undefined || !this.ports.watched(ferret)) return false;
    const before = this.#kept.get(ferret);
    const at = iso(this.ports.nowMs());
    const same = before?.launch === live.launch ? before : undefined;
    // Said again with no words: the ones it gave before still stand.
    const words = message ?? same?.message;
    const said: DoneSaid = {
      launch: live.launch,
      at,
      since: same?.since ?? at,
      ...(words === undefined ? {} : { message: words }),
    };
    try {
      await this.ports.write(ferret, said);
    } catch (error) {
      this.ports.warn(`the done of ${ferret} could not be kept, so it ends now: ${String(error)}`);
      return false;
    }
    this.#kept.set(ferret, said);
    await this.ports
      .noteStarted(ferret)
      .catch((error: unknown) => this.ports.warn(`what ${ferret} started could not be noted: ${String(error)}`));
    await this.#show(ferret, true);
    await this.#tell(ferret, 'session.done_said', {});
    return true;
  }

  /** The ferret said something else about itself after its done. Whether there was one to take back. */
  async takeBack(ferret: string, why: string): Promise<boolean> {
    await this.#load();
    if (!this.#kept.has(ferret)) return false;
    await this.#forget(ferret);
    await this.#tell(ferret, 'session.done_taken_back', { reason: why });
    return true;
  }

  /** Its harness reported that a turn ended. */
  async turnEnded(ferret: string): Promise<void> {
    await this.#load();
    if (this.#kept.has(ferret)) await this.#try(ferret, 'turn-end');
  }

  /** One round: ends what stands at rest without a report, and what has waited to the last limit. */
  async tick(): Promise<void> {
    await this.#load();
    await Promise.all(
      [...this.#kept].map(async ([ferret, said]) => {
        const now = this.ports.nowMs();
        if (now < (this.#notBefore.get(ferret) ?? 0)) return;
        const live = this.ports.live(ferret);
        if (live?.launch !== said.launch) {
          await this.#forget(ferret);
          // The launch that runs now said nothing since (any word of its own takes the done back), so what stands on its row is this done's.
          if (live !== undefined) await this.#show(ferret, false);
          return;
        }
        if (live.idle && now - Date.parse(said.at) >= DONE_IDLE_MS) await this.#try(ferret, 'at-rest');
        // Also for one at rest that something still held: a log with no end, a mailbox that cannot be read. A stop that just failed waits.
        if (this.#kept.get(ferret) !== said || now < (this.#notBefore.get(ferret) ?? 0)) return;
        if (now - Date.parse(said.since) >= DONE_LIMIT_MS) await this.#try(ferret, 'limit');
      }),
    );
  }

  /**
   * After a start of the daemon the files are read once. One older than the limit whose ferret is at work is put away: another
   * build may have run in between and never known of it. One at rest is looked at like any other, whatever its age.
   */
  #load(): Promise<void> {
    this.#loaded ??= (async () => {
      for (const ferret of this.ports.everyLive()) {
        const said = await this.ports.read(ferret).catch(() => undefined);
        if (said === undefined) continue;
        const old = this.ports.nowMs() - Date.parse(said.since) >= DONE_LIMIT_MS;
        if (old && this.ports.live(ferret)?.idle !== true) await this.#forget(ferret);
        else this.#kept.set(ferret, said);
      }
    })();
    return this.#loaded;
  }

  async #try(ferret: string, why: Why): Promise<void> {
    if (this.#trying.has(ferret)) return;
    this.#trying.add(ferret);
    try {
      let said = this.#kept.get(ferret);
      const done = await this.ports.finish(ferret, said?.message, REASONS[why], async () => {
        // Read again inside the queue: it may have been said anew, or taken back, while this waited its turn.
        const now = this.#kept.get(ferret);
        if (now === undefined || now.at !== said?.at) return false;
        said = now;
        return await this.#stands(ferret, now, why);
      });
      if (done) await this.#forget(ferret);
      else if (!this.#kept.has(ferret)) await this.#show(ferret, false);
    } catch (error) {
      this.#notBefore.set(ferret, this.ports.nowMs() + TRY_AGAIN_MS);
      this.ports.warn(`${ferret} said done and could not be stopped; it is tried again: ${String(error)}`);
    } finally {
      this.#trying.delete(ferret);
    }
  }

  async #stands(ferret: string, said: DoneSaid, why: Why): Promise<boolean> {
    const live = this.ports.live(ferret);
    if (live?.launch !== said.launch) {
      await this.#forget(ferret);
      return false;
    }
    if (why !== 'limit' && !(await this.#atPrompt(ferret, why))) return false;
    const mail = await this.ports.pending(ferret);
    const saidAt = Date.parse(said.at);
    if (mail.owner?.waits === true || after(mail.owner?.lastAt, saidAt)) {
      await this.#forget(ferret);
      await this.#tell(ferret, 'session.done_taken_back', { reason: 'the owner wrote after it' });
      return false;
    }
    // An old one that another build let go on with new work is no done of this turn.
    if (why === 'at-rest' && this.ports.nowMs() - saidAt >= DONE_LIMIT_MS && after(mail.lastHandedAt, saidAt)) {
      await this.#forget(ferret);
      return false;
    }
    // The limit ends a turn that will not end, never work the done said nothing of: handed over after it, or shortly before, for what
    // is typed into a busy pane is read only once the command that said done has come back. Not known is not none.
    const unread = mail.pending === 'unknown';
    const more = unread || after(mail.lastWorkAt, saidAt - DONE_LIMIT_MS);
    if (why === 'limit' && more && (await this.ports.screen(ferret)) !== 'clear') {
      const what = unread ? 'whether it was handed more work could not be read' : 'it was handed more work';
      await this.#forget(ferret);
      await this.#tell(ferret, 'session.done_taken_back', { reason: `${what}, and it is still at work` });
      return false;
    }
    // Not known whether the owner wrote: it waits, and the last limit bounds that.
    return why === 'limit' || mail.owner !== undefined;
  }

  /**
   * A turn's end report is believed once the pane stands at its prompt: a hook of the person may have held the turn back. The pane alone is
   * not: Codex takes its working line away while it writes its answer. The last limit asks no log, or one without an end would hold it.
   */
  async #atPrompt(ferret: string, why: Why): Promise<boolean> {
    const until = this.ports.nowMs() + (why === 'turn-end' ? DONE_PROMPT_MS : 0);
    for (;;) {
      if ((await this.ports.screen(ferret)) === 'clear' && !(await this.ports.turnRuns(ferret))) return true;
      if (this.ports.nowMs() >= until) return false;
      await this.ports.sleep(LOOK_EVERY_MS);
    }
  }

  async #forget(ferret: string): Promise<void> {
    this.#kept.delete(ferret);
    this.#notBefore.delete(ferret);
    await this.ports
      .remove(ferret)
      .catch((error: unknown) => this.ports.warn(`the done of ${ferret} could not be put away: ${String(error)}`));
  }

  async #show(ferret: string, stands: boolean): Promise<void> {
    await this.ports.show(ferret, stands).catch(() => undefined);
  }

  async #tell(ferret: string, type: string, data: Readonly<Record<string, unknown>>): Promise<void> {
    await this.ports.history(ferret, type, data).catch(() => undefined);
  }
}
