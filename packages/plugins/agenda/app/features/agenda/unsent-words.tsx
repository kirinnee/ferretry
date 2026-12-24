/**
 * "YOU HAD STARTED AN ANSWER HERE. IT WAS NOT SENT:" the words typed on THIS device that were never sent, drawn on a page that turned
 * answered or closed (another device answered it, or the ferret ended it). Each question with the words typed for it (a half-filled form's
 * picks and texts; the message box needs no line: it still holds its words on the page), one Copy for all,
 * and a Remove that takes them off this device for good. Nothing is sent and nothing is put into another box.
 *
 * What it reads is what the device already keeps for a half-filled form (`use-kept.ts`); the page that SENT
 * an answer removes its entry, so a page that sent shows nothing, and an entry that holds exactly what the machine took shows nothing either.
 * Never for an input item (passwords, codes) nor for a plugin's own card: nothing typed there is kept, so nothing is shown.
 */

import { Button } from '@ferretry/app';
import { useEffect, useMemo, useRef, useState } from 'react';
import { forgetKept, peekKept, putKept } from '../../hooks/use-kept.ts';
import { olderFormKeptKey } from '../../lib/older-form.ts';
import type { AgendaRound } from '../../lib/agenda-round.ts';
import { type FormField, keptQuestions, readKept, unchangedFieldIds } from '../../lib/form-values.ts';
import { CHANGE_LABEL, changeOpenKey, changeWordsKey } from '../../lib/change-words.ts';
import { currentRound, itemDraftKey, itemPageOf } from '../../lib/item-page.ts';
import { wordsOf } from './item/item-sections.tsx';
import { useUndo } from './left-words.tsx';

/** One question and what was typed for it. */
export interface UnsentLine {
  readonly title: string;
  readonly text: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The long form's kept entry: its form, the titles it was answered under, and the long texts that left their question. */
const longEntry = (
  raw: string,
): {
  readonly form: string;
  readonly titles: Readonly<Record<string, string>>;
  readonly sig: Readonly<Record<string, string>>;
  readonly wrote: readonly UnsentLine[];
} => {
  try {
    const body: unknown = JSON.parse(raw);
    if (!isRecord(body) || typeof body.form !== 'string') return { form: '', titles: {}, sig: {}, wrote: [] };
    const strings = (value: unknown): Record<string, string> =>
      Object.fromEntries(
        Object.entries(isRecord(value) ? value : {}).filter(
          (pair): pair is [string, string] => typeof pair[1] === 'string',
        ),
      );
    const titles = strings(body.titles);
    const sig = strings(body.sig);
    const wrote: UnsentLine[] = [];
    if (isRecord(body.wrote))
      for (const each of Object.values(body.wrote))
        if (isRecord(each) && typeof each.title === 'string' && typeof each.text === 'string' && each.text !== '')
          wrote.push({ title: each.title, text: each.text });
    return { form: body.form, titles, sig, wrote };
  } catch {
    return { form: '', titles: {}, sig: {}, wrote: [] };
  }
};

/** What the machine took in the closed round (a form's values), when the read carries it. */
export const takenOf = (round: AgendaRound): Readonly<Record<string, unknown>> => {
  const reply = (
    round.agenda.rounds.at(-1) as { readonly reply?: { readonly answer?: { readonly values?: unknown } } } | undefined
  )?.reply;
  const values = reply?.answer?.values;
  return isRecord(values) ? values : {};
};

/** Whether what the machine took for a field is what he had typed or picked: a text trimmed, a list of picks in any order. */
const sameAnswer = (taken: unknown, answer: string): boolean =>
  Array.isArray(taken)
    ? taken.map(String).sort().join(', ') === answer.split(', ').sort().join(', ')
    : typeof taken === 'string' && taken.trim() === answer;

/** The lines to show, pure: what was typed here, left out where the machine took exactly that. */
const unsentLines = (input: {
  readonly fields: readonly FormField[];
  /** Each kept form (the short form's draft, the long form's) with the titles it was answered under, when it has them. */
  readonly kept: readonly {
    readonly text: string;
    readonly titles: Readonly<Record<string, string>>;
    /** The long form only: the fingerprint of each section's words when he answered, and of the closed page's sections now. */
    readonly sig?: Readonly<Record<string, string>>;
    readonly sigNow?: Readonly<Record<string, string>>;
  }[];
  readonly wrote: readonly UnsentLine[];
  readonly taken: Readonly<Record<string, unknown>>;
}): readonly UnsentLine[] => {
  const lines: UnsentLine[] = [];
  const seen = new Set<string>();
  for (const entry of input.kept) {
    const kept = readKept(entry.text);
    if (kept === undefined) continue;
    const stayed = unchangedFieldIds(input.fields, kept);
    // The question and the words are the ones he saw and typed, from the kept entry itself; a line is left out as "taken" only when that
    // question is still the same one (a reworded "Delete it?" turned "Keep it?" must never turn his Yes around, nor count as taken).
    for (const each of keptQuestions(kept)) {
      if (seen.has(each.id)) continue;
      // A long form's question mostly stands in the section's BODY, which the shape does not hold: its fingerprint says whether the words are the same
      // (an entry with none for this id counts as different).
      const sameWords =
        entry.sig === undefined || (entry.sig[each.id] !== undefined && entry.sig[each.id] === entry.sigNow?.[each.id]);
      if (stayed.has(each.id) && sameWords && sameAnswer(input.taken[each.id], each.answer)) continue;
      seen.add(each.id);
      const title = entry.titles[each.id] ?? each.question;
      lines.push({ title: sameWords ? title : `Typed for an earlier wording of “${title}”:`, text: each.answer });
    }
    // Words a changed question LEFT in the entry while his page was open (a reworded or removed question, a pick as well as a text): shown under the
    // question as it was, never as an answer to the one that stands now.
    for (const each of kept.left ?? []) {
      const stands = input.fields.some(field => field.id === each.id) || entry.sigNow?.[each.id] !== undefined;
      if (lines.some(line => line.text === each.answer && line.title.includes(each.question))) continue;
      lines.push({
        title: stands
          ? `Typed for an earlier wording of “${each.question}”:`
          : `Typed for a question that is not asked any more: “${each.question}”:`,
        text: each.answer,
      });
    }
  }
  // A long text that left its question (the question was reworded or went while his page was open) is by definition words typed for another wording.
  for (const each of input.wrote)
    if (!lines.some(line => line.text === each.text))
      lines.push({ title: `Typed for an earlier wording of “${each.title}”:`, text: each.text });
  return lines;
};

export function UnsentWords({
  owner,
  daemon,
  id,
  round,
  hidden,
  closedHere = false,
  typing = false,
}: {
  readonly owner: object;
  readonly daemon: string;
  readonly id: string;
  /** The read of the closed item, when it is an agenda. */
  readonly round: AgendaRound | undefined;
  /** This page saw the item OPEN and it closed under the owner (not a page opened on an item that was already closed). */
  readonly closedHere?: boolean;
  /** Words are in the message box, or being typed there: nothing moves and nothing takes the focus. */
  readonly typing?: boolean;
  /** An input item, a plugin's own card, or a page that sent its own answer: nothing here. */
  readonly hidden: boolean;
}) {
  const [removed, setRemoved] = useState(0);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'refused'>('idle');
  const undo = useUndo();
  const keys = useMemo(
    () =>
      round === undefined
        ? { older: olderFormKeptKey(daemon, id), form: undefined, long: undefined, change: undefined }
        : {
            older: olderFormKeptKey(daemon, id),
            change: changeWordsKey(daemon, id),
            form: `${daemon}/${round.id}/form/${round.agenda.rounds.length}`,
            long: itemDraftKey(daemon, id, currentRound(round)),
          },
    [daemon, id, round],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `removed` is the signal that the entries were taken away
  const lines = useMemo(() => {
    if (hidden) return [];
    const long = longEntry(keys.long === undefined ? '' : peekKept(owner, keys.long));
    // The words typed under Change that were never sent (another device answered first): a line of their own, unless the machine took exactly them.
    const change = keys.change === undefined ? '' : peekKept(owner, keys.change).trim();
    const took = (
      round?.agenda.rounds.at(-1) as { readonly reply?: { readonly answer?: { readonly text?: unknown } } } | undefined
    )?.reply?.answer?.text;
    const changeLines: readonly UnsentLine[] =
      change === '' || (typeof took === 'string' && took.trim() === change)
        ? []
        : [{ title: CHANGE_LABEL, text: change }];
    return [
      ...changeLines,
      ...unsentLines({
        fields: round?.action.type === 'form' ? round.action.fields : [],
        kept: [
          // The OLDER kind of form keeps its picks under the item alone, with the questions inside the entry.
          { text: peekKept(owner, keys.older), titles: {} },
          { text: keys.form === undefined ? '' : peekKept(owner, keys.form), titles: {} },
          {
            text: long.form,
            titles: long.titles,
            sig: long.sig,
            sigNow: Object.fromEntries(
              (round === undefined ? [] : (itemPageOf(round)?.sections ?? [])).map(section => [
                section.id,
                wordsOf(section),
              ]),
            ),
          },
        ],
        wrote: long.wrote,
        taken: round === undefined ? {} : takenOf(round),
      }),
    ];
  }, [hidden, owner, keys, round, removed]);
  // The item closed under his hands, perhaps far down a phone's page: ONCE, when the block first shows, the page goes back to its head ("Answered"
  // above the block) at once and without animation, and the focus goes to the block (the field he was in is gone; no keyboard pops up).
  // Never for a page opened on a closed item, never on a later re-read, never while words are in the message box.
  const box = useRef<HTMLElement | null>(null);
  const moved = useRef(false);
  const shown = lines.length > 0;
  useEffect(() => {
    if (!shown || moved.current || !closedHere) return;
    // Decided the FIRST time the block shows: words in the message box then mean it never moves, even after he sends or clears them.
    moved.current = true;
    if (typing) return;
    const block = box.current;
    // The sheet is what scrolls (scrollIntoView on a scroller never moves its own content): its top shows "Answered" and the block, the first thing in it.
    const sheet = block?.closest<HTMLElement>('.fy-ask-sheet');
    if (sheet !== null && sheet !== undefined) {
      sheet.scrollTop = 0;
      sheet.scrollIntoView?.({ block: 'nearest', behavior: 'auto' });
    }
    block?.focus({ preventScroll: true });
  }, [shown, closedHere, typing]);
  if (lines.length === 0) return undo.line === null ? null : <div className="fy-ask-unsent__undo">{undo.line}</div>;
  const all = lines.map(line => `${line.title}\n${line.text}`).join('\n\n');
  return (
    <section aria-label="Words not sent" className="fy-ask-unsent" data-ask-unsent="" ref={box} tabIndex={-1}>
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
            const gone = [
              keys.older,
              keys.form,
              keys.long,
              keys.change,
              keys.change === undefined ? undefined : changeOpenKey(daemon, id),
            ].flatMap(key => (key === undefined ? [] : [{ key, words: peekKept(owner, key) }]));
            for (const { key } of gone) forgetKept(owner, key);
            undo.hold(() => {
              for (const { key, words } of gone) putKept(owner, key, words);
              setRemoved(count => count + 1);
            });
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
