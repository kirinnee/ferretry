/**
 * WHAT THE SMALL CARD ON A NUMBER SAYS (the number beside an agenda item's, a task's and a topic's title). Three facts and nothing else: what the
 * thing is, where it stands, whether it needs the person. Pure, so the words are asserted without a DOM; `number-card.tsx` draws them.
 *
 * A private thing shows its number only: no card at all (`null`), so the number never opens a window that says what a private thing is about.
 */

export type NumberKind = 'item' | 'task' | 'topic';

export interface NumberFacts {
  readonly kind: NumberKind;
  /** Where it stands, in the words the page already uses for it ("Waiting for you", "In progress", "Open"). Left out when the page has none. */
  readonly stands?: string | undefined;
  /** Whether it needs the person now. Left out when the page cannot say; then the card says nothing about it. */
  readonly needsYou?: boolean | undefined;
  /** A private thing: its number shows, its card does not. */
  readonly isPrivate?: boolean | undefined;
}

export interface NumberCardRow {
  readonly label: string;
  readonly text: string;
}

const WHAT: Record<NumberKind, string> = {
  item: 'An agenda item',
  task: 'A task',
  topic: 'A topic',
};

/** The rows of the card, in reading order; `null` when there is no card (a private thing). */
export function numberCardRows(facts: NumberFacts): readonly NumberCardRow[] | null {
  if (facts.isPrivate === true) return null;
  const rows: NumberCardRow[] = [{ label: 'What it is', text: WHAT[facts.kind] }];
  const stands = facts.stands?.trim() ?? '';
  if (stands !== '') rows.push({ label: 'Where it stands', text: stands });
  if (facts.needsYou === true) rows.push({ label: 'Needs you', text: 'Yes, it waits for you.' });
  else if (facts.needsYou === false) rows.push({ label: 'Needs you', text: 'No.' });
  return rows;
}

/** The same facts as one sentence for a screen reader: "A task. Where it stands: In progress. Needs you: No." */
export function numberCardSpoken(rows: readonly NumberCardRow[]): string {
  return rows
    .map((row, at) => (at === 0 ? `${row.text}.` : `${row.label}: ${row.text.replace(/\.$/u, '')}.`))
    .join(' ');
}
