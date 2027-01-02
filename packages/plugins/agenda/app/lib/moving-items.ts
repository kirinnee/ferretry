/**
 * A MOVE THE OWNER PICKED, WHILE THE COMPUTER MAKES IT. The Warden asks where a ferret shall go, and the pick is the move itself: it is made before the
 * answer counts, which takes seconds to a minute. Every other item leaves the list at the press; this one stays in its place without a
 * button, as "Moving Fern to spare-login…", until the computer has answered, so the list never reads "All done" over a move that may still fail. Then it says
 * for a few seconds that the pick is taken: a ferret that ends right after its start is asked about again in that time. It never says "moved", for the
 * same yes comes when the ferret ends its background jobs first, and for one that takes the other ferrets of its login along later.
 */
import type { AskFull, AskRow } from '../../contract/index.ts';
import type { AgendaOutbox, AgendaOutboxEntry, AgendaOutboxRequest } from '../features/outbox/agenda-outbox.ts';

/** The pick in the Warden's question that moves nothing. A row of this plugin's tests reads it from the Warden, so the two never part. */
export const LEAVE_HERE = 'Leave it here';
/** How long it stands that the pick is taken. */
export const MOVED_MS = 10_000;

/** Whether a row is the Warden's question where a ferret shall go: the one question with options it raises. */
export const isMoveQuestion = (row: Partial<Pick<AskRow, 'raiser' | 'type' | 'raisedBy'>>): boolean =>
  row.raiser === 'warden' && row.raisedBy === 'daemon' && row.type === 'choice';

/** The pick an answer to that question makes, in its own words; `undefined` for any other item, and for a pick that moves nothing. */
export const pickedMove = (
  row: Partial<Pick<AskRow, 'raiser' | 'type' | 'raisedBy'>>,
  request: AgendaOutboxRequest,
): string | undefined => {
  if (!isMoveQuestion(row) || request.route !== 'act') return undefined;
  const { response } = request.body as { readonly response?: { readonly choice?: unknown } };
  return typeof response?.choice === 'string' && response.choice !== LEAVE_HERE ? response.choice : undefined;
};

export interface MovingItem {
  readonly daemonId: string;
  readonly row: AskRow;
  readonly pick: string;
  /** The computer has said yes. */
  readonly done: boolean;
}

const moveOf = (entry: AgendaOutboxEntry, done: boolean): MovingItem | undefined => {
  const pick = entry.stays === undefined ? undefined : pickedMove(entry.stays, entry.request);
  return entry.stays === undefined || pick === undefined
    ? undefined
    : { daemonId: entry.daemonId, row: entry.stays, pick, done };
};

/** Who goes where by a pick, in the question's own words. */
const partsOf = (pick: string, title: string, name: string) => {
  // The Warden writes "and the other ferret" for one and "and the other 3 ferrets" for more.
  const others = / and the other (\d+ ferrets?|ferret)$/u.exec(pick);
  const all = /^Move (.+ ferrets) to /u.exec(title)?.[1];
  return {
    who: all ?? `${name}${others === null ? '' : ` and the other ${others[1]}`}`,
    goes: all === undefined && others === null ? 'goes' : 'go',
    login: others === null ? pick : pick.slice(0, others.index),
  } as const;
};

/**
 * What counted when a pick came too late: the question was answered already, and the closed item says with what. `undefined` when it does not say a
 * pick; then the computer's own words stand. The same pick as this device's own is never said to be another's: it may be its own first try.
 */
export const pickedBefore = (
  title: string,
  closed: Pick<AskFull, 'state' | 'answer' | 'answeredBy'>,
  own?: string,
): string | undefined => {
  const { effect, choice } = (closed.answer ?? {}) as { readonly effect?: unknown; readonly choice?: unknown };
  if (closed.state === 'open' || effect !== 'choose' || typeof choice !== 'string') return undefined;
  const name = /^Where should (.+) go\?$/u.exec(title)?.[1] ?? 'This ferret';
  const other = choice !== own && closed.answeredBy?.startsWith('device:') === true;
  const where = other ? 'picked on another device' : 'picked already';
  if (choice === LEAVE_HERE) return `${name} stays where it is, ${where}.`;
  const { who, goes, login } = partsOf(choice, title, name);
  return `${who} ${goes} to ${login}, ${where}.`;
};

/** What one row says. `name` is the ferret's; a question about every ferret of a login names them in its own title. */
export const movingWords = ({ row, pick, done }: MovingItem, name: string | undefined, sent: boolean): string => {
  const { who, goes, login } = partsOf(pick, row.title, name ?? 'this ferret');
  if (done) return `Your pick is taken: ${who} ${goes} to ${login}.`;
  return sent ? `Moving ${who} to ${login}…` : `Not sent yet: move ${who} to ${login}.`;
};

/** The rows of an open list with one more in the place the computer gives it: the most urgent first, then the newest. */
export const inPlace = (rows: readonly AskRow[], row: AskRow): readonly AskRow[] => {
  const others = rows.filter(each => each.id !== row.id);
  const at = others.findIndex(
    each => each.urgency < row.urgency || (each.urgency === row.urgency && Date.parse(each.at) < Date.parse(row.at)),
  );
  return at === -1 ? [...others, row] : [...others.slice(0, at), row, ...others.slice(at)];
};

/** The moves this device asked for that are on their way or were just made. */
export class MovingItems {
  readonly #moved = new Map<string, MovingItem>();
  readonly #listeners = new Set<() => void>();
  #shown: readonly MovingItem[] = [];

  constructor(
    private readonly outbox: Pick<AgendaOutbox, 'snapshot' | 'subscribe'>,
    private readonly setTimer: (run: () => void, ms: number) => unknown = (run, ms) => setTimeout(run, ms),
  ) {
    outbox.subscribe(() => this.#publish());
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** The same array until something changes. */
  snapshot = (): readonly MovingItem[] => this.#shown;

  /** The try of an answer is over, told before it leaves the outbox. */
  over(entry: AgendaOutboxEntry, sure: boolean): void {
    const move = sure ? moveOf(entry, true) : undefined;
    if (move === undefined) return;
    this.#moved.set(entry.id, move);
    this.setTimer(() => {
      this.#moved.delete(entry.id);
      this.#publish();
    }, MOVED_MS);
  }

  #publish(): void {
    const away = this.outbox
      .snapshot()
      .flatMap(entry => (this.#moved.has(entry.id) ? [] : [moveOf(entry, false)]))
      .filter(move => move !== undefined);
    const next = [...away, ...this.#moved.values()];
    if (next.length === 0 && this.#shown.length === 0) return;
    this.#shown = next;
    for (const listener of this.#listeners) listener();
  }
}
