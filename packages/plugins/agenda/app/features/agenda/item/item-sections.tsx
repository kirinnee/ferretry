/**
 * THE SECTIONS OF A LONG FORM: each question has its own words (a title and a body) and, right under them, its answer: the field control
 * a form uses, so a field looks and works the same here. Nothing is required: "3 of 5 answered" and Send goes with what is answered.
 *
 * What is picked is kept on this device under the machine, the item and the ROUND (a round that asks the same questions again opens
 * blank, and two machines never share a draft). A section whose words (title or body) changed since the pick was made loses that pick, and the
 * page says so. When the round is answered the picks are let go and the page shows what was answered, with no count and no buttons.
 */

import { useEffect, useId, useState } from 'react';
import { useKept } from '../../../hooks/use-kept.ts';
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
  withAnswer,
} from '../../../lib/form-values.ts';
import { currentRound, type ItemPageView } from '../../../lib/item-page.ts';
import { Button, WorkProse } from '../../../shell.ts';
import { Options } from '../ask-form.tsx';

/** The text answer that went when its question changed: shown once, not counted, and copyable. */
function Wrote({ words }: { readonly words: string | undefined }) {
  if (words === undefined) return null;
  return (
    <div className="fy-item__wrote" data-item-wrote="">
      <p className="fy-item__line">You wrote:</p>
      <p className="fy-item__wroteText">{words}</p>
      <Button
        onClick={() => void globalThis.navigator?.clipboard?.writeText(words)}
        size="sm"
        type="button"
        variant="quiet"
      >
        Copy
      </Button>
    </div>
  );
}

interface SectionsProps {
  readonly read: AgendaRound;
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
}

/** A short fingerprint of a section's words: a changed question is told from the same one by it. */
const wordsOf = (section: { readonly title: string; readonly body: string }): string => {
  let hash = 5381;
  for (const char of `${section.title}\u0000${section.body}`)
    hash = (Math.imul(hash, 33) + (char.codePointAt(0) ?? 0)) | 0;
  return String(hash >>> 0);
};

const readSig = (raw: string): Readonly<Record<string, string>> | undefined => {
  if (raw === '') return undefined;
  try {
    const body = JSON.parse(raw) as unknown;
    return typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as Record<string, string>)
      : undefined;
  } catch {
    return undefined;
  }
};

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

export function ItemSections(props: SectionsProps) {
  // One slot a machine, an item and a round: a new round (or another machine) is a new draft, never the last one's.
  const slot = `${props.daemon}/${props.read.id}/item/${currentRound(props.read)}`;
  return <SectionsBody key={slot} {...props} slot={slot} />;
}

function SectionsBody({
  read,
  page,
  owner,
  slot,
  disabled,
  sendDisabled,
  pressed,
  onAnswer,
  wordsStay,
}: SectionsProps & { readonly slot: string }) {
  const open = read.state === 'open' && read.answering !== true;
  const fields: readonly FormField[] = read.action.type === 'form' ? read.action.fields : [];
  const [raw, write] = useKept<string>(owner, slot, { persist: true });
  const [sigRaw, writeSig] = useKept<string>(owner, `${slot}/words`, { persist: true });
  const sig = Object.fromEntries(page.sections.map(section => [section.id, wordsOf(section)]));
  const sigNow = JSON.stringify(sig);
  // The draft is worked out ONCE, purely: fields that stayed AND words that stayed. A pick made for other words of a question is not in it,
  // so it is never on the screen, counted or sent, not even for the moment before the effect writes.
  const before = readSig(sigRaw);
  const restored = restoreDraft(fields, readKept(raw));
  const changed = page.sections.filter(
    section => before?.[section.id] !== undefined && before[section.id] !== sig[section.id],
  );
  const lost = changed.filter(section => restored.draft[section.id] !== undefined);
  const draft = lost.reduce<FormDraft>((held, section) => withAnswer(held, section.id, undefined), restored.draft);
  // What the page said about it, and the words of a text answer that went (shown once, so a typo fix never costs him his writing).
  const [told, setTold] = useState(restored.changed);
  const [gone, setGone] = useState<readonly { readonly id: string; readonly title: string; readonly wrote?: string }[]>(
    [],
  );
  // ONE effect, ONE write: the draft and its fingerprint are kept together, from the same pure result.
  useEffect(() => {
    // A round that is not open keeps nothing: the effect below lets it go, and this one must never write it back.
    if (!open || (!restored.changed && lost.length === 0 && sigRaw === sigNow)) return;
    if (restored.changed) setTold(true);
    if (lost.length > 0)
      setGone(held => [
        ...held.filter(each => !lost.some(section => section.id === each.id)),
        ...lost.map(section => {
          const answer = restored.draft[section.id];
          const field = fields.find(each => each.id === section.id);
          return {
            id: section.id,
            title: section.title,
            ...(field?.type === 'text' && typeof answer === 'string' && answer !== '' ? { wrote: answer } : {}),
          };
        }),
      ]);
    if (restored.changed || lost.length > 0) write(() => keepForm(fields, draft));
    if (sigRaw !== sigNow) writeSig(() => sigNow);
  }, [open, restored.changed, restored, lost, sigRaw, sigNow, fields, draft, write, writeSig]);
  // The answer was taken: what was kept for it is let go, so it can never come back under a reused place.
  useEffect(() => {
    if (read.state === 'open') return;
    write(() => '');
    writeSig(() => '');
  }, [read.state, write, writeSig]);
  const base = useId();
  const change = (next: FormDraft): void => write(() => keepForm(fields, next));
  const count = answeredCount(fields, draft);
  const given = open ? undefined : answeredValues(read);
  return (
    <div className="fy-item__sections" data-item-sections="">
      {told && open ? (
        <p className="fy-item__line" data-form-changed="" role="status">
          The form changed. Answers to fields that stayed the same are kept.
        </p>
      ) : null}
      {gone.length > 0 && open ? (
        <p className="fy-item__line" data-item-questions-changed="" role="status">
          {gone.length === 1 ? 'A question changed: ' : 'Questions changed: '}
          {gone.map(each => each.title).join(', ')}. The answer you gave {gone.length === 1 ? 'to it is' : 'to them is'}{' '}
          gone.
        </p>
      ) : null}
      {page.sections.map(section => {
        const field = fields.find(each => each.id === section.id);
        const answer = given?.[section.id];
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
              <WorkProse docKey={`agenda:${read.id}:section:${section.id}`} text={section.body} />
            )}
            {open ? <Wrote words={gone.find(each => each.id === section.id)?.wrote} /> : null}
            {field === undefined ? null : open ? (
              <div className="fy-item__answer">
                {field.label === section.title ? null : (
                  <p className="fy-item__fieldLabel" data-item-field-label="">
                    {field.label}
                  </p>
                )}
                <Options change={change} disabled={disabled} draft={draft} field={field} label={field.label} />
              </div>
            ) : answer === undefined ? null : (
              <p className="fy-item__given" data-item-given="">
                You answered: {typeof answer === 'string' ? answer : answer.join(', ')}
              </p>
            )}
          </section>
        );
      })}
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
          <Button
            busy={pressed === 'form'}
            className="fy-item__main"
            data-item-send=""
            disabled={(sendDisabled ?? disabled) || count.answered === 0}
            onClick={() => {
              if (!(sendDisabled ?? disabled) && count.answered > 0) onAnswer(read, formReply(fields, draft));
            }}
            type="button"
            variant="primary"
          >
            Send
          </Button>
        </div>
      )}
    </div>
  );
}
