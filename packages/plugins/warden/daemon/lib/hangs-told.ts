/**
 * ONE HANG IS ONE LETTER: which ferrets that hang somebody was already told of. Two looks find the same hang (the sweep sees it frozen,
 * the stuck ladder gets no answer), each under a key of its own, and the ladder goes on after the first letter; so the mark stands on the
 * FERRET, on disk, and the next step is no second letter. It goes when the hang is over: one that comes again is a new one.
 *
 * NO FLAG IS NO LIFE. What the liveness monitor saw is in memory only, so for a quarter of an hour after a restart of Ferretry nobody says
 * that the ferret is frozen. The mark ends only on what was SEEN of the ferret since it was set, so the mark keeps what that is compared with.
 */
import { instantMs } from './time.ts';

/** What is known of a ferret that hangs, now. */
export interface HangSigns {
  /** The stuck ladder keeps its case: also while the Warden itself stopped it. */
  readonly onLadder: boolean;
  readonly runs: boolean;
  /** Its turn is over: it waits for words, and hangs no more. */
  readonly atRest: boolean;
  /** The pane it runs in: another one is another start. */
  readonly launch?: string | undefined;
  /** When the MODEL last wrote, as its transcript dates it. A word typed to it, or a key, never moves this. */
  readonly wroteAt?: string | undefined;
  /** When a counter on its screen last rose. What is on the screen otherwise is no life: a key moves that too. */
  readonly countedAt?: string | undefined;
  /** When the count of its tokens last rose: the model at work, and not only a clock. */
  readonly tokensAt?: string | undefined;
  /** When a command was last seen running under it, and which one (its process). */
  readonly commandAt?: string | undefined;
  readonly command?: string | undefined;
  /** The turn it is in, as this run of Ferretry names it. */
  readonly turn?: string | undefined;
}

/** `told`: a lead or the owner's one notice has it. `seen`: only the sweep's own item says it. */
type HangBy = 'told' | 'seen';
interface HangMark {
  readonly at: string;
  readonly by: HangBy;
  readonly launch: string;
  readonly wroteAt: string;
  /** The command that ran under it then. Seen again, also after a restart, it is no life. */
  readonly command: string;
  /**
   * When the owner's item of this hang buzzed; `quiet`: it was written without, beside another one's alert, or the sweep's own item was the
   * alert. Empty: there is none yet.
   */
  readonly rang: string;
  /** `runs`: with no command under it, the clock of its harness ran on while it hung (a long thought), so that clock is no life either. */
  readonly clock: string;
}

/**
 * Ferrets that hang together are one alert: an item this soon after another one's alert stands there quietly, while that other item is still
 * open: whoever opens it sees them all. A full machine makes just this.
 */
export const ONE_ALERT_MS = 10 * 60_000;
const QUIET = 'quiet';

/** A counter that rose this short a while before the mark was running as the hang was told. */
const CLOCK_RUNS_MS = 2 * 60_000;

type Members = Readonly<Record<string, readonly string[]>>;

const readMark = ([
  at = '',
  by = '',
  launch = '',
  wroteAt = '',
  command = '',
  rang = '',
  clock = '',
]: readonly string[]): HangMark => ({
  at,
  by: by === 'seen' ? 'seen' : 'told',
  launch,
  wroteAt,
  command,
  rang,
  clock,
});

const written = ({ at, by, launch, wroteAt, command, rang, clock }: HangMark): readonly string[] => [
  at,
  by,
  launch,
  wroteAt,
  command,
  rang,
  clock,
];

/** Whether the ferret showed life since the mark, ended, or was started again. */
export function hangIsOver(mark: Omit<HangMark, 'by' | 'rang'>, now: HangSigns, turnBefore?: string): boolean {
  if (now.onLadder) return false;
  if (!now.runs || now.atRest) return true;
  const since = (at: string | undefined, before: string): boolean =>
    (instantMs(at) ?? -Infinity) > (instantMs(before) ?? Infinity);
  // The harness shows its own clock while a command runs, also a stuck one, and while it thinks: under the very command of the mark, and
  // where that clock ran already as it was marked, only tokens are life.
  const isSameCommand = now.command !== undefined && now.command === mark.command;
  // That command only ended: that it was seen running until then is no life, and a clock that runs on after it is a thought like any other.
  const hasEnded = now.command === undefined && mark.command !== '';
  const clockSaysNothing = isSameCommand || hasEnded || mark.clock === 'runs';
  return (
    (now.launch !== undefined && mark.launch !== '' && now.launch !== mark.launch) ||
    since(now.wroteAt, mark.wroteAt === '' ? mark.at : mark.wroteAt) ||
    since(clockSaysNothing ? now.tokensAt : now.countedAt, mark.at) ||
    (!isSameCommand && !hasEnded && since(now.commandAt, mark.at)) ||
    (now.turn !== undefined && turnBefore !== undefined && now.turn !== turnBefore)
  );
}

export interface HangsToldPorts {
  readonly memory: { read(): Promise<Members>; write(told: Members): Promise<void> };
  /** Throws when the ferret cannot be read: then its hang stands. */
  signs(ferret: string): Promise<HangSigns>;
  /** Whether the owner's item of this ferret's hang is open. Not known is `false`: an alert too many, never one too few. */
  itemOpen(ferret: string): Promise<boolean>;
  nowIso(): string;
}

export class HangsTold {
  /** One change of the memory at a time. */
  private chain: Promise<unknown> = Promise.resolve();
  /** One item of the owner at a time, so two written together are not two alerts. */
  private items: Promise<unknown> = Promise.resolve();
  /** The turn each marked ferret was last seen in. A turn has no name that outlives this run of Ferretry. */
  private readonly turns = new Map<string, string>();

  constructor(private readonly ports: HangsToldPorts) {}

  /** Whether a lead, or the owner's one notice, has this hang. */
  async told(ferret: string): Promise<boolean> {
    const mark = (await this.ports.memory.read())[ferret];
    return mark !== undefined && readMark(mark).by === 'told';
  }

  /** Whether a hang somebody was told of, in whatever way, is not over yet. */
  async stands(ferret: string): Promise<boolean> {
    return Object.hasOwn(await this.ports.memory.read(), ferret);
  }

  async mark(ferret: string, by: HangBy = 'told'): Promise<void> {
    const signs = await this.ports.signs(ferret).catch((): Partial<HangSigns> => ({}));
    if (signs.turn !== undefined && !this.turns.has(ferret)) this.turns.set(ferret, signs.turn);
    await this.change(marks => {
      const before = marks[ferret];
      if (before === undefined) {
        const now = this.ports.nowIso();
        const ran = (instantMs(now) ?? Infinity) - (instantMs(signs.countedAt) ?? -Infinity) <= CLOCK_RUNS_MS;
        const clock = signs.command === undefined && ran ? 'runs' : '';
        return {
          ...marks,
          [ferret]: written({
            at: now,
            by,
            launch: signs.launch ?? '',
            wroteAt: signs.wroteAt ?? '',
            command: signs.command ?? '',
            rang: by === 'seen' ? QUIET : '',
            clock,
          }),
        };
      }
      const mark = readMark(before);
      // The sweep's own item is the alert of this hang: the one that takes its place later has none.
      const rang = by === 'seen' && mark.rang === '' ? QUIET : mark.rang;
      const next = mark.by === 'told' ? mark.by : by;
      return next === mark.by && rang === mark.rang
        ? marks
        : { ...marks, [ferret]: written({ ...mark, by: next, rang }) };
    });
  }

  /**
   * Writes the owner's item of a hang: with an alert for its first one, without for every later one and for one that comes {@link ONE_ALERT_MS}
   * or less after the alert of another ferret that hangs, whose item is still open. `write` answers whether the item was made now; only then is it remembered.
   */
  async item<T>(ferret: string, write: (buzzes: boolean) => Promise<T>, made: (written: T) => boolean): Promise<T> {
    const item = this.items.then(async () => {
      const now = this.ports.nowIso();
      const marks = await this.ports.memory.read();
      const first = (marks[ferret] === undefined ? '' : readMark(marks[ferret]).rang) === '';
      const buzzes = first && !(await this.rangJustNow(marks, now));
      const answer = await write(buzzes);
      if (first && made(answer)) await this.rings(ferret, buzzes ? now : QUIET).catch(() => undefined);
      return answer;
    });
    this.items = item.catch(() => undefined);
    return await item;
  }

  private async rangJustNow(marks: Members, now: string): Promise<boolean> {
    const near = (instantMs(now) ?? 0) - ONE_ALERT_MS;
    for (const [ferret, mark] of Object.entries(marks))
      if (
        (instantMs(readMark(mark).rang) ?? -Infinity) >= near &&
        (await this.ports.itemOpen(ferret).catch(() => false))
      )
        return true;
    return false;
  }

  private async rings(ferret: string, rang: string): Promise<void> {
    await this.change(marks => {
      const before = marks[ferret];
      if (before === undefined) return marks;
      return { ...marks, [ferret]: written({ ...readMark(before), rang }) };
    });
  }

  /** Nobody got the word after all: the next step tells of it again. */
  async drop(ferret: string): Promise<void> {
    await this.forget(new Set([ferret]));
  }

  /** Forgets every hang that is over. With none marked it is one read. */
  async look(): Promise<void> {
    const over = new Set<string>();
    for (const [ferret, mark] of Object.entries(await this.ports.memory.read())) {
      const signs = await this.ports.signs(ferret).catch(() => undefined);
      if (signs === undefined) continue;
      if (hangIsOver(readMark(mark), signs, this.turns.get(ferret))) over.add(ferret);
      else if (signs.turn !== undefined) this.turns.set(ferret, signs.turn);
    }
    if (over.size > 0) await this.forget(over);
  }

  private async forget(gone: ReadonlySet<string>): Promise<void> {
    for (const ferret of gone) this.turns.delete(ferret);
    await this.change(marks => Object.fromEntries(Object.entries(marks).filter(([ferret]) => !gone.has(ferret))));
  }

  private async change(edit: (marks: Members) => Members): Promise<void> {
    const changed = this.chain.then(async () => {
      const before = await this.ports.memory.read();
      const next = edit(before);
      if (next !== before) await this.ports.memory.write(next);
    });
    this.chain = changed.catch(() => undefined);
    await changed;
  }
}
