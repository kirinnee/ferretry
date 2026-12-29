/**
 * THE SECTIONS OF A LONG FORM: each question has its own words (a title and a body) and, right under them, its answer: the field control
 * a form uses, so a field looks and works the same here. Nothing is required: "3 of 5 answered" and Send goes with what is answered.
 *
 * What he answered is kept on this device as ONE entry per machine, item and ROUND (a round that asks the same questions again opens blank,
 * and two machines never share a draft): his answers, a fingerprint of each question's words, and any long text that had to leave. It is written
 * only once he has answered something, and the page that takes the answer removes it (`forgetKept`). A section whose words (title, label or
 * body) changed since he answered loses that answer, and the page names the question. A TEXT he wrote is never gone for good: it stays under its
 * question (or, when the question was taken out, at the end) with Copy until the round is answered, also after another tab or a reload.
 */

import { useEffect, useId, useRef, useState } from 'react';
import { useKept } from '../../../hooks/use-kept.ts';
import { LeftBlock, useUndo } from '../left-words.tsx';
import type { AgendaRound, AgendaRoundReply } from '../../../lib/agenda-round.ts';
import {
  answeredCount,
  type FormDraft,
  type FormField,
  formReply,
  isAnswered,
  keepForm,
  readKept,
  restoreDraft,
  untouched,
  withAnswer,
  withLeftBack,
} from '../../../lib/form-values.ts';
import { longEntryOf } from '../../../lib/carry-words.ts';
import { currentRound, itemDraftKey, type ItemPageView } from '../../../lib/item-page.ts';
import { Button, WorkProse } from '../../../shell.ts';
import { useMergeCardsHere } from '../merge-cards-here.tsx';
import { FromBefore, Options, useTellReply } from '../ask-form.tsx';

interface SectionsProps {
  readonly read: AgendaRound;
  /** "You answered", or who else did: said before the answer of a closed form. */
  readonly answeredLead?: string | undefined;
  readonly page: ItemPageView;
  readonly owner: object;
  readonly daemon: string;
  /** The fields are off (the round is not open, or an answer is on its way). */
  readonly disabled: boolean;
  /** Send is off: also while the topic is read again, which must never close his keyboard by locking the fields. */
  readonly sendDisabled?: boolean;
  readonly pressed: string | null;
  readonly onAnswer: (round: AgendaRound, reply: AgendaRoundReply) => void;
  /** Words wait in the message box: they are not sent with this. */
  readonly wordsStay: boolean;
  /** The arrow of the message box sends the answers: no Send here. */
  readonly byArrow?: boolean | undefined;
  /** Told what stands in the fields, at first and on every change. */
  readonly onReply?: ((reply: AgendaRoundReply | undefined) => void) | undefined;
}

/** A long text that left its question: what it was called then, and what he wrote. */
type Wrote = Readonly<Record<string, { readonly title: string; readonly text: string }>>;

/** A short fingerprint of a section's words: a changed question is told from the same one by it. */
export const wordsOf = (section: { readonly title: string; readonly body: string }): string => {
  let hash = 5381;
  for (const char of `${section.title}\u0000${section.body}`)
    hash = (Math.imul(hash, 33) + (char.codePointAt(0) ?? 0)) | 0;
  return String(hash >>> 0);
};

/** Whether the kept answer of `id` was made for a text field (the shapes of the kept form say so: `[id, type, …]`). */
const wasText = (shapes: readonly string[], id: string): boolean =>
  shapes.some(shape => {
    try {
      const [at, type] = JSON.parse(shape) as [unknown, unknown];
      return at === id && type === 'text';
    } catch {
      return false;
    }
  });

/** What was answered in the closed round, by field id, when the read carries it. */
const answeredValues = (read: AgendaRound): Readonly<Record<string, string | readonly string[]>> | undefined => {
  const reply = (
    read.agenda.rounds.at(-1) as { readonly reply?: { readonly answer?: { readonly values?: unknown } } } | undefined
  )?.reply;
  const values = reply?.answer?.values;
  return typeof values === 'object' && values !== null
    ? (values as Record<string, string | readonly string[]>)
    : undefined;
};

/** The text he wrote that left its question: shown under it (or at the end), not counted, and copyable. */
function WroteBlock({
  title,
  text,
  kind,
  onRemove,
}: {
  readonly onRemove?: () => void;
  readonly title: string;
  readonly text: string;
  /** `named`: typed for a question that has another title now; `earlier`: the title is the same but its words (the body) changed. */
  readonly kind: 'named' | 'earlier';
}) {
  return (
    <div className="fy-item__wrote" data-item-wrote="">
      <p className="fy-item__line">
        {kind === 'earlier' ? `Typed for an earlier wording of “${title}”:` : `You wrote, for “${title}”:`}
      </p>
      <p className="fy-item__wroteText">{text}</p>
      <div className="fy-item__wroteActions">
        <Button onClick={() => void globalThis.navigator?.clipboard?.writeText(text)} type="button" variant="quiet">
          Copy
        </Button>
        {onRemove === undefined ? null : (
          <Button data-item-wrote-remove="" onClick={onRemove} type="button" variant="quiet">
            Remove
          </Button>
        )}
      </div>
    </div>
  );
}

export function ItemSections(props: SectionsProps) {
  // One place a machine, an item and a round: a new round (or another machine) is a new draft, never the last one's.
  const slot = itemDraftKey(props.daemon, props.read.id, currentRound(props.read));
  return <SectionsBody key={slot} {...props} slot={slot} />;
}

function SectionsBody({
  read,
  answeredLead,
  page,
  owner,
  slot,
  disabled,
  sendDisabled,
  pressed,
  onAnswer,
  wordsStay,
  byArrow = false,
  onReply,
}: SectionsProps & { readonly slot: string }) {
  const open = read.state === 'open' && read.answering !== true;
  const cards = useMergeCardsHere();
  const fields: readonly FormField[] = read.action.type === 'form' ? read.action.fields : [];
  const [raw, write] = useKept<string>(owner, slot, { persist: true });
  const entry = longEntryOf(raw);
  const sig = Object.fromEntries(page.sections.map(section => [section.id, wordsOf(section)]));
  const sigNow = JSON.stringify(sig);
  // The fields' own shape (label, type, options) is a signal too: a changed label alone must be named.
  const fieldsNow = JSON.stringify(fields);
  const titles = Object.fromEntries(page.sections.map(section => [section.id, section.title]));
  // Worked out ONCE, purely, from what is KEPT: the answers that stayed (fields that stayed AND words that stayed), and the text answers that
  // left (a changed title, label or body, or a question taken out). None of it is on screen, counted or sent before the effect writes.
  const kept = readKept(entry.form);
  const restored = restoreDraft(fields, kept);
  const changedWords = page.sections.filter(
    section => entry.sig[section.id] !== undefined && entry.sig[section.id] !== sig[section.id],
  );
  // A typed text stays under the reworded question, marked "from before"; a pick does not: it meant the words it was picked under.
  const isText = (id: string): boolean =>
    fields.some(field => field.id === id && field.type === 'text') && wasText(kept?.shapes ?? [], id);
  const draft = changedWords
    .filter(section => !isText(section.id))
    .reduce<FormDraft>((held, section) => withAnswer(held, section.id, undefined), restored.draft);
  const before = [
    ...new Set([
      ...restored.before.filter(id => Object.hasOwn(draft, id)),
      ...changedWords.flatMap(section => (isText(section.id) && Object.hasOwn(draft, section.id) ? [section.id] : [])),
    ]),
  ];
  const leaving = Object.entries(kept?.draft ?? {}).filter(
    ([id, answer]) =>
      typeof answer === 'string' && answer !== '' && draft[id] === undefined && wasText(kept?.shapes ?? [], id),
  );
  const lostAll = Object.entries(kept?.draft ?? {}).filter(([id]) => draft[id] === undefined);
  const wrote: Wrote = {
    ...entry.wrote,
    ...Object.fromEntries(
      leaving.map(([id, text]) => [id, { title: entry.titles[id] ?? titles[id] ?? id, text: text as string }]),
    ),
  };
  // Every answer a reworded BODY dropped (a pick as well as a text) is kept in `left` too, under the question as it was: `wrote` has one place a
  // question, so a body reworded twice would lose the first text, and a pick is no text at all. Words already left by a changed label stay as they are.
  const dropped = changedWords.flatMap((section): (typeof restored.left)[number][] => {
    if (Object.hasOwn(draft, section.id)) return [];
    const value = kept !== undefined && Object.hasOwn(kept.draft, section.id) ? kept.draft[section.id] : undefined;
    const answer = (typeof value === 'string' ? value : (value ?? []).join(', ')).trim();
    return answer === '' || restored.left.some(had => had.id === section.id && had.answer === answer)
      ? []
      : [
          {
            id: section.id,
            question: entry.titles[section.id] ?? section.title,
            answer,
            ...(wasText(kept?.shapes ?? [], section.id) ? {} : { picked: true as const }),
          },
        ];
  });
  const leftNow = [...dropped, ...restored.left];
  const text = (nextDraft: FormDraft, nextWrote: Wrote, still = before): string =>
    Object.keys(nextDraft).length === 0 && Object.keys(nextWrote).length === 0 && leftNow.length === 0
      ? ''
      : JSON.stringify({ form: keepForm(fields, nextDraft, leftNow, still), sig, titles, wrote: nextWrote });
  /** Words left by a reworded or removed question that are not already shown as a long text that left; Remove takes one away for good. */
  const shownLeft = leftNow.filter(
    each =>
      !Object.entries(wrote).some(([wroteId, had]) => wroteId === each.id && had.text.trim() === each.answer.trim()),
  );
  const undo = useUndo();
  // What an Undo needs is what the page holds NOW, not what it held at the press.
  const latest = useRef({ fields, sig, titles });
  latest.current = { fields, sig, titles };
  /** The entry as it stands now, with only the taken-away words added back (a newer long text of the same question sends the older one to the left list). */
  const putBack = (
    held: string,
    back: readonly (typeof restored.left)[number][],
    backWrote?: readonly [string, Wrote[string]][],
  ) => {
    const now = longEntryOf(held);
    const current = latest.current;
    const wroteNow: Record<string, Wrote[string]> = { ...now.wrote };
    const asLeft: (typeof restored.left)[number][] = [...back];
    for (const [wroteId, each] of backWrote ?? []) {
      if (Object.hasOwn(wroteNow, wroteId)) asLeft.push({ id: wroteId, question: each.title, answer: each.text });
      else wroteNow[wroteId] = each;
    }
    return JSON.stringify({
      form: withLeftBack(current.fields, now.form, asLeft),
      sig: Object.keys(now.sig).length === 0 ? current.sig : now.sig,
      titles: Object.keys(now.titles).length === 0 ? current.titles : now.titles,
      wrote: wroteNow,
    });
  };
  const closeUndo = undo.clear;
  useEffect(() => {
    if (!open) closeUndo();
  }, [open, closeUndo]);
  const removeLeft = (gone: (typeof restored.left)[number]): void => {
    undo.hold(() => write(held => putBack(held, [gone])));
    write(() =>
      JSON.stringify({
        form: keepForm(
          fields,
          draft,
          leftNow.filter(each => each !== gone),
          before,
        ),
        sig,
        titles,
        wrote,
      }),
    );
  };
  /** A long text that left its question goes for good with Remove (and the same words in the left part, which is the same text said once). */
  const removeWrote = (id: string): void => {
    const gone = wrote[id];
    if (gone === undefined) return;
    const nextWrote = Object.fromEntries(Object.entries(wrote).filter(([key]) => key !== id));
    // The same words said once as a left line go with it, but only THIS question's: "Yes" of another question is another answer.
    const taken = leftNow.filter(each => each.id === id && each.answer.trim() === gone.text.trim());
    const nextLeft = leftNow.filter(each => !taken.includes(each));
    undo.hold(() => write(held => putBack(held, taken, [[id, gone]])));
    write(() =>
      Object.keys(draft).length === 0 && Object.keys(nextWrote).length === 0 && nextLeft.length === 0
        ? ''
        : JSON.stringify({ form: keepForm(fields, draft, nextLeft, before), sig, titles, wrote: nextWrote }),
    );
  };
  const [told, setTold] = useState(restored.changed);
  /** The questions whose answer had to go, and whether his words were kept (a long text) or only a pick was lost. */
  const [named, setNamed] = useState<
    readonly { readonly id: string; readonly title: string; readonly kept: boolean }[]
  >([]);
  // ONE effect, ONE write: only when the kept entry is not the form that is on the page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the pure result above is what is written; `raw`, `open` and the words are the signals
  useEffect(() => {
    if (!open || (!restored.changed && lostAll.length === 0 && changedWords.length === 0)) return;
    if (restored.changed) setTold(true);
    setNamed(held => [
      ...held,
      ...lostAll
        .map(([id]) => ({
          id,
          title: titles[id] ?? entry.titles[id] ?? id,
          kept: leaving.some(([leftId]) => leftId === id),
        }))
        .filter(each => !held.some(had => had.id === each.id)),
    ]);
    write(() => text(draft, wrote));
  }, [raw, open, sigNow, fieldsNow]);
  // A round that is not open keeps what is there: the page that SENT the answer removed it, and on a page another device answered it is what
  // "You had started an answer here. It was not sent:" shows (and Remove takes away).
  const base = useId();
  const change = (next: FormDraft): void => write(() => text(next, wrote, [...untouched(before, draft, next)]));
  const count = answeredCount(fields, draft);
  const reply = formReply(fields, draft, before);
  useTellReply<AgendaRoundReply>(open && count.answered > 0 ? reply : undefined, onReply);
  const given = open ? undefined : answeredValues(read);
  const sectionIds = new Set(page.sections.map(section => section.id));
  const orphans = Object.entries(wrote).filter(([id]) => !sectionIds.has(id));
  // What is said is decided when it is drawn: a pick he answered again no longer asks, a question taken out is not asked for.
  const names = (list: readonly { readonly title: string }[]): string => list.map(each => `“${each.title}”`).join(', ');
  // A question whose words he removed has nothing "kept below" any more, so it is no longer named as kept.
  const keptNamed = named.filter(
    each => each.kept && (Object.hasOwn(wrote, each.id) || shownLeft.some(one => one.id === each.id)),
  );
  const pickNamed = named.filter(each => !each.kept);
  const again = pickNamed.filter(each => {
    const field = fields.find(one => one.id === each.id);
    return field !== undefined && !isAnswered(field, draft);
  });
  const goneAway = pickNamed.filter(each => !fields.some(one => one.id === each.id));
  const note = [
    keptNamed.length === 0
      ? ''
      : `${keptNamed.length === 1 ? 'A question changed' : 'Questions changed'}: ${names(keptNamed)}. What you wrote is kept below: look at it again.`,
    again.length === 0 ? '' : `${names(again)} changed. Please answer ${again.length === 1 ? 'it' : 'them'} again.`,
    goneAway.length === 0 ? '' : `${names(goneAway)} ${goneAway.length === 1 ? 'is' : 'are'} not asked any more.`,
  ]
    .filter(each => each !== '')
    .join(' ');
  return (
    <div className="fy-item__sections" data-item-sections="">
      {told && open ? (
        <p className="fy-item__line" data-form-changed="" role="status">
          The form changed. Answers to questions that stayed the same are kept.
          {shownLeft.length > 0 ? ' What you had typed for the others is shown below.' : ''}
        </p>
      ) : null}
      {note !== '' && open ? (
        <p className="fy-item__note" data-item-questions-changed="" role="status">
          {note}
        </p>
      ) : null}
      {page.sections.map(section => {
        const field = fields.find(each => each.id === section.id);
        const answer = given?.[section.id];
        const lostText = Object.hasOwn(wrote, section.id) ? wrote[section.id] : undefined;
        return (
          <section
            aria-labelledby={`${base}-${section.id}`}
            className="fy-item__section"
            data-answered={field !== undefined && isAnswered(field, draft) ? '' : undefined}
            data-section={section.id}
            key={section.id}
          >
            <h3 className="fy-item__sectionTitle" id={`${base}-${section.id}`}>
              {section.title}
            </h3>
            {section.body === '' ? null : (
              <WorkProse docKey={`agenda:${read.id}:section:${section.id}`} text={section.body} {...cards} />
            )}
            {open && lostText !== undefined ? (
              // The words were typed for a question that is not this one: name the old title, or (same title, other body) the earlier wording.
              lostText.title === section.title ? (
                <WroteBlock
                  kind="earlier"
                  onRemove={() => removeWrote(section.id)}
                  text={lostText.text}
                  title={section.title}
                />
              ) : (
                <WroteBlock
                  kind="named"
                  onRemove={() => removeWrote(section.id)}
                  text={lostText.text}
                  title={lostText.title}
                />
              )
            ) : null}
            {field === undefined ? null : open ? (
              <div className="fy-item__answer">
                {field.label === section.title ? null : (
                  <p className="fy-item__fieldLabel" data-item-field-label="">
                    {field.label}
                  </p>
                )}
                <Options change={change} disabled={disabled} draft={draft} field={field} label={field.label} />
                {before.includes(field.id) ? <FromBefore /> : null}
              </div>
            ) : answer === undefined ? null : (
              <p className="fy-item__given" data-item-given="">
                {answeredLead ?? 'You answered'}: {typeof answer === 'string' ? answer : answer.join(', ')}
              </p>
            )}
            {/* What he had typed for an earlier wording of THIS question stands under it, never under another. */}
            {open
              ? shownLeft
                  .filter(each => each.id === section.id)
                  .map(each => (
                    <LeftBlock
                      earlier={each.question === section.title}
                      key={`${each.id}\u0000${each.question}\u0000${each.answer}`}
                      onRemove={() => removeLeft(each)}
                      words={each}
                    />
                  ))
              : null}
          </section>
        );
      })}
      {open
        ? orphans.map(([id, each]) => (
            <WroteBlock key={id} kind="named" onRemove={() => removeWrote(id)} text={each.text} title={each.title} />
          ))
        : null}
      {open
        ? shownLeft
            .filter(each => !sectionIds.has(each.id))
            .map(each => (
              <LeftBlock
                key={`${each.id}\u0000${each.question}\u0000${each.answer}`}
                onRemove={() => removeLeft(each)}
                words={each}
              />
            ))
        : null}
      {undo.line}
      {fields.length === 0 || !open ? null : (
        <div className="fy-item__foot">
          <p className="fy-item__count" data-item-count="" role="status">
            {count.answered} of {count.total} answered
          </p>
          {wordsStay ? (
            <p className="fy-item__line" data-item-words="">
              Your words in the message box are not sent with a form. They stay there.
            </p>
          ) : null}
          {byArrow ? null : (
            <Button
              busy={pressed === 'form'}
              className="fy-item__main"
              data-item-send=""
              disabled={(sendDisabled ?? disabled) || count.answered === 0}
              onClick={() => {
                if (!(sendDisabled ?? disabled) && count.answered > 0) onAnswer(read, reply);
              }}
              type="button"
              variant="primary"
            >
              Send
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
