/**
 * "YOU HAD STARTED AN ANSWER HERE. IT WAS NOT SENT:" the words typed on THIS device that were never sent, drawn on a page that turned
 * answered or closed (another device answered it, or the ferret ended it). Each question with the words typed for it, one Copy for all,
 * and a Remove that takes them off this device for good. Nothing is sent and nothing is put into another box.
 *
 * What it reads is what the device already keeps for a half-filled form and the page's own message box (`use-kept.ts`); the page that SENT
 * an answer removes its entry, so a page that sent shows nothing, and an entry that holds exactly what the machine took shows nothing either.
 * Never for an input item (passwords, codes) nor for a plugin's own card: nothing typed there is kept, so nothing is shown.
 */

import { Button } from '@ferretry/app';
import { useMemo, useState } from 'react';
import { forgetKept, peekKept } from '../../hooks/use-kept.ts';
import type { AgendaRound } from '../../lib/agenda-round.ts';
import { type FormField, formReply, readKept } from '../../lib/form-values.ts';
import { currentRound, itemPageOf } from '../../lib/item-page.ts';
import { itemDraftKey } from './item/item-sections.tsx';

/** One question and what was typed for it. */
export interface UnsentLine {
  readonly title: string;
  readonly text: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The long form's kept entry: its form, and the long texts that left their question. */
const longEntry = (raw: string): { readonly form: string; readonly wrote: readonly UnsentLine[] } => {
  try {
    const body: unknown = JSON.parse(raw);
    if (!isRecord(body) || typeof body.form !== 'string') return { form: '', wrote: [] };
    const wrote: UnsentLine[] = [];
    if (isRecord(body.wrote))
      for (const each of Object.values(body.wrote))
        if (isRecord(each) && typeof each.title === 'string' && typeof each.text === 'string' && each.text !== '')
          wrote.push({ title: each.title, text: each.text });
    return { form: body.form, wrote };
  } catch {
    return { form: '', wrote: [] };
  }
};

/** What the machine took in the closed round (a form's values, or its words), when the read carries it. */
const takenOf = (
  round: AgendaRound,
): { readonly values: Readonly<Record<string, unknown>>; readonly text: string | undefined } => {
  const reply = (
    round.agenda.rounds.at(-1) as
      | { readonly reply?: { readonly answer?: { readonly values?: unknown; readonly text?: unknown } } }
      | undefined
  )?.reply;
  const values = reply?.answer?.values;
  const text = reply?.answer?.text;
  return { values: isRecord(values) ? values : {}, text: typeof text === 'string' ? text : undefined };
};

const said = (value: string | readonly string[]): string => (typeof value === 'string' ? value : value.join(', '));
const sameWords = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The lines to show, pure: what was typed here, left out where the machine took exactly that. */
export const unsentLines = (input: {
  readonly fields: readonly FormField[];
  readonly titles: Readonly<Record<string, string>>;
  readonly kept: readonly string[];
  readonly wrote: readonly UnsentLine[];
  readonly box: string;
  readonly taken: ReturnType<typeof takenOf>;
}): readonly UnsentLine[] => {
  const lines: UnsentLine[] = [];
  const seen = new Set<string>();
  for (const text of input.kept) {
    const draft = readKept(text)?.draft;
    if (draft === undefined) continue;
    for (const [id, value] of Object.entries(formReply(input.fields, draft).values)) {
      if (seen.has(id) || sameWords(input.taken.values[id], value)) continue;
      seen.add(id);
      const field = input.fields.find(each => each.id === id);
      lines.push({ title: input.titles[id] ?? field?.label ?? id, text: said(value) });
    }
  }
  for (const each of input.wrote) if (!lines.some(line => line.text === each.text)) lines.push(each);
  const box = input.box.trim();
  if (box !== '' && box !== input.taken.text?.trim()) lines.push({ title: 'Your message', text: box });
  return lines;
};

export function UnsentWords({
  owner,
  daemon,
  id,
  round,
  hidden,
}: {
  readonly owner: object;
  readonly daemon: string;
  readonly id: string;
  /** The read of the closed item, when it is an agenda. */
  readonly round: AgendaRound | undefined;
  /** An input item, a plugin's own card, or a page that sent its own answer: nothing here. */
  readonly hidden: boolean;
}) {
  const [removed, setRemoved] = useState(0);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'refused'>('idle');
  const keys = useMemo(
    () =>
      round === undefined
        ? { form: undefined, long: undefined, words: `${daemon}/${id}/words` }
        : {
            form: `${daemon}/${round.id}/form/${round.agenda.rounds.length}`,
            long: itemDraftKey(daemon, id, currentRound(round)),
            words: `${daemon}/${id}/words`,
          },
    [daemon, id, round],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `removed` is the signal that the entries were taken away
  const lines = useMemo(() => {
    if (hidden) return [];
    const long = longEntry(keys.long === undefined ? '' : peekKept(owner, keys.long));
    const page = round === undefined ? undefined : itemPageOf(round);
    return unsentLines({
      fields: round?.action.type === 'form' ? round.action.fields : [],
      titles: Object.fromEntries((page?.sections ?? []).map(section => [section.id, section.title])),
      kept: [keys.form === undefined ? '' : peekKept(owner, keys.form), long.form],
      wrote: long.wrote,
      box: peekKept(owner, keys.words),
      taken: round === undefined ? { values: {}, text: undefined } : takenOf(round),
    });
  }, [hidden, owner, keys, round, removed]);
  if (lines.length === 0) return null;
  const all = lines.map(line => `${line.title}\n${line.text}`).join('\n\n');
  return (
    <section aria-label="Words not sent" className="fy-ask-unsent" data-ask-unsent="">
      <p className="fy-ask-unsent__title">You had started an answer here. It was not sent:</p>
      {lines.map(line => (
        <div className="fy-ask-unsent__line" data-ask-unsent-line="" key={`${line.title}\u0000${line.text}`}>
          <p className="fy-ask-unsent__ask">{line.title}</p>
          <p className="fy-ask-unsent__text">{line.text}</p>
        </div>
      ))}
      <div className="fy-ask-unsent__actions">
        <Button
          onClick={() => {
            const written = globalThis.navigator?.clipboard?.writeText(all);
            if (written === undefined) return setCopy('refused');
            written.then(
              () => setCopy('copied'),
              () => setCopy('refused'),
            );
          }}
          size="sm"
          type="button"
          variant="quiet"
        >
          {copy === 'copied' ? 'Copied' : 'Copy'}
        </Button>
        <Button
          data-ask-unsent-remove=""
          onClick={() => {
            for (const key of [keys.form, keys.long, keys.words]) if (key !== undefined) forgetKept(owner, key);
            setRemoved(count => count + 1);
          }}
          size="sm"
          type="button"
          variant="quiet"
        >
          Remove
        </Button>
      </div>
      {copy === 'refused' ? (
        <p className="fy-ask-unsent__ask" data-ask-unsent-refused="" role="status">
          Your browser would not copy. Select the words above and copy them yourself.
        </p>
      ) : null}
    </section>
  );
}
