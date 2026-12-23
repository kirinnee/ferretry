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

interface SectionsProps {
  readonly read: AgendaRound;
  readonly page: ItemPageView;
  readonly owner: object;
  readonly daemon: string;
  readonly disabled: boolean;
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
  pressed,
  onAnswer,
  wordsStay,
}: SectionsProps & { readonly slot: string }) {
  const open = read.state === 'open' && read.answering !== true;
  const fields: readonly FormField[] = read.action.type === 'form' ? read.action.fields : [];
  const [raw, write] = useKept<string>(owner, slot);
  const [sigRaw, writeSig] = useKept<string>(owner, `${slot}/words`);
  const restored = restoreDraft(fields, readKept(raw));
  const { draft } = restored;
  const sig = Object.fromEntries(page.sections.map(section => [section.id, wordsOf(section)]));
  const sigNow = JSON.stringify(sig);
  const [told, setTold] = useState(restored.changed);
  const [questions, setQuestions] = useState(false);
  // A pick made for other words of the same question is let go, and said once.
  useEffect(() => {
    const before = readSig(sigRaw);
    if (sigRaw === sigNow) return;
    writeSig(() => sigNow);
    if (before === undefined) return;
    const changed = page.sections.filter(
      section => before[section.id] !== undefined && before[section.id] !== sig[section.id],
    );
    const cleaned = changed.reduce<FormDraft>((held, section) => withAnswer(held, section.id, undefined), draft);
    if (changed.length > 0 && changed.some(section => draft[section.id] !== undefined)) {
      write(() => keepForm(fields, cleaned));
      setQuestions(true);
    }
  }, [sigRaw, sigNow, sig, page.sections, draft, fields, write, writeSig]);
  useEffect(() => {
    if (!restored.changed) return;
    setTold(true);
    write(() => keepForm(fields, draft));
  }, [restored.changed, fields, draft, write]);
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
      {questions && open ? (
        <p className="fy-item__line" data-item-questions-changed="" role="status">
          A question changed, so the answer you gave to it is gone.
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
            disabled={disabled || count.answered === 0}
            onClick={() => {
              if (!disabled && count.answered > 0) onAnswer(read, formReply(fields, draft));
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
