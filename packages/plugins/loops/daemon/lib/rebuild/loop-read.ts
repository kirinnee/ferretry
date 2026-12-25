/**
 * THE LOOP READ: what the owner sees of one task's rebuild loop. Pure: the rows, the book and what other plugins know of each
 * ferret come in; the answer goes out. A fact nobody knows is `null`, never 0 (a 0 reads as "free" or "empty").
 */
import {
  type Book,
  type LoopRead,
  type LoopSeatKind,
  type LoopSeatRead,
  loopRoleOf,
  type RoundRunRow,
  STORED_ROLE,
} from '../../../contract/index.ts';
import type { RoleRecord, RoundMeta } from '../round-store.ts';
import { smallNotes } from './small-notes.ts';

/** What other plugins know of one ferret: Ferrets' model, the start line's wait and Usage's figures. Every part may be missing. */
export interface SeatKnown {
  readonly model: string | null;
  readonly waiting: string | null;
  readonly spend:
    | {
        readonly tokens: { readonly input: number; readonly cached: number; readonly output: number } | null;
        readonly usdMicros: number | null;
        readonly context: { readonly tokens: number; readonly window: number | null } | null;
        /** Usage has read it only in part: every figure here is a floor. */
        readonly partial: boolean;
      }
    | undefined;
}

export interface LoopReadFacts {
  readonly task: string;
  readonly run: RoundRunRow | undefined;
  /** The most failed rounds before the loop stops and asks. */
  readonly of: number;
  readonly rounds: readonly { readonly meta: RoundMeta; readonly roles: readonly RoleRecord[] }[];
  readonly book: Book;
  readonly known: (ferret: string) => SeatKnown;
  /** The focus areas a reviewer seat looks at, in words. */
  readonly areaOf: (slot: string) => string;
}

/** The order a person reads a round in. */
const ORDER: readonly LoopSeatKind[] = ['builder', 'reviewer', 'dampener', 'checkpointer', 'redesign'];

/** The seat of a role row: its slot when it has one, else what the stored role word says (a row an older runner wrote). */
const seatOf = (role: RoleRecord): LoopSeatKind | undefined => {
  const named = role.slot === undefined ? undefined : loopRoleOf(role.slot);
  if (named !== undefined) return named;
  return (Object.keys(STORED_ROLE) as LoopSeatKind[]).find(seat => STORED_ROLE[seat] === role.role);
};

const times = (count: number): string => (count === 1 ? '1 time' : `${String(count)} times`);
const plural = (n: number, word: string): string => `${String(n)} ${word}${n === 1 ? '' : 's'}`;

/** `review:<maker>:<area>`: read by area, then by maker. */
const slotKey = (slot: string | undefined): string => {
  const [, maker = '0', area = '0'] = (slot ?? '').split(':');
  return `${area.padStart(3, '0')}:${maker.padStart(3, '0')}`;
};

const seatRead = (role: RoleRecord, seat: LoopSeatKind, facts: LoopReadFacts): LoopSeatRead => {
  const known = facts.known(role.ferret);
  return {
    role: seat,
    area: seat === 'reviewer' && role.slot !== undefined ? facts.areaOf(role.slot) : null,
    ferret: role.ferret,
    model: known.model,
    from: role.startedAt,
    to: role.endedAt ?? null,
    waiting: known.waiting,
    tokens: known.spend?.tokens ?? null,
    usdMicros: known.spend?.usdMicros ?? null,
    context: known.spend?.context ?? null,
    partial: known.spend?.partial ?? false,
  };
};

export const projectLoopRead = (facts: LoopReadFacts): LoopRead => {
  const { run, book } = facts;
  if (run === undefined) return { task: facts.task, run: null, rounds: [], notes: [] };
  const mine = <Row extends { readonly generation: number }>(rows: readonly Row[]): readonly Row[] =>
    rows.filter(row => row.generation === run.generation);
  const weighings = mine(book.weighings);
  const rounds = facts.rounds.map(({ meta, roles }) => {
    const here = <Row extends { readonly round: number }>(rows: readonly Row[]): readonly Row[] =>
      rows.filter(row => row.round === meta.n);
    const decided: string[] = [];
    const sentBack = here(mine(book.tries)).reduce((most, row) => Math.max(most, row.sentBack), 0);
    if (sentBack > 0) decided.push(`The builder was sent back ${times(sentBack)} for red checks.`);
    const weighing = here(weighings).at(-1)?.weighing;
    if (weighing !== undefined) {
      const of = (place: string) => weighing.places.filter(each => each.place === place).length;
      decided.push(
        `Weighed: ${String(of('need'))} must be fixed, ${plural(of('note'), 'small note')}, ${String(of('merged'))} merged.`,
      );
    }
    const checkpoint = here(mine(book.checkpoints)).at(-1);
    if (checkpoint !== undefined)
      decided.push(
        `Worth going on: ${{ 'go-on': 'go on', 'cannot-be-reached': 'cannot be reached', 'not-worth-it': 'not worth it' }[checkpoint.answer.answer]}. ${checkpoint.answer.why}`,
      );
    const redesign = here(mine(book.redesigns)).at(-1);
    if (redesign !== undefined)
      decided.push(`Approach: ${redesign.answer.answer === 'keep' ? 'kept' : 'a new design'}. ${redesign.answer.why}`);
    const seats = roles
      .flatMap(role => {
        const seat = seatOf(role);
        return seat === undefined ? [] : [{ role, seat }];
      })
      .sort(
        (a, b) =>
          ORDER.indexOf(a.seat) - ORDER.indexOf(b.seat) || slotKey(a.role.slot).localeCompare(slotKey(b.role.slot)),
      )
      .map(({ role, seat }) => seatRead(role, seat, facts));
    return { n: meta.n, state: meta.state, head: meta.headSha, seats, decided };
  });
  const notes = [...smallNotes(book, run.generation)];
  return { task: facts.task, run: { state: run.state, reason: run.reason, of: facts.of }, rounds, notes };
};
