/**
 * THE FORM OF AN AGENDA ROUND, answered where it is asked. One block a field, in the form's order: yes/no is two buttons, a
 * pick-one is a list of cards (a drop-down from {@link DROP_DOWN_FROM} options on), a pick-many is checkboxes, text is a box that
 * grows. The recommended option wears a tag and is never picked for the owner. Every field is a question in its own words; an option's
 * detail is small under it.
 *
 * What is picked is kept on this device beside the page's other kept words (`useKept`), so closing the page loses nothing; a
 * rewritten round keeps the answers of fields that are the same and every typed text (`restoreDraft`), and says so once. Nothing is required.
 * THE FORM HAS NO SEND OF ITS OWN where a message box stands under it (Kirin, 2026-12-26): the arrow there sends fields, words and files in one
 * press, so the form tells the page its answer (`onReply`). Only where no box can take it does it draw its Send. Built by `lib/form-values.ts`.
 */

import { Check } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Button, ChoiceList, SelectBox, Textarea } from '../../shell.ts';
import {
  answeredCount,
  DROP_DOWN_FROM,
  type FormDraft,
  type FormField,
  type FormReply,
  formReply,
  isAnswered,
  keepForm,
  optionsOf,
  readKept,
  restoreDraft,
  untouched,
  withAnswer,
  withLeftBack,
  YES_NO,
} from '../../lib/form-values.ts';
import { useKept } from '../../hooks/use-kept.ts';
import { LeftBlock, useUndo } from './left-words.tsx';
import './ask-form.css';

export interface AskFormProps {
  readonly fields: readonly FormField[];
  /** Where this device keeps the picks, and under which key: the page's own (daemon, ask). */
  readonly owner: object;
  readonly keptKey: string;
  /** The round cannot be answered now (read afresh, answered, or an answer is on its way). */
  readonly disabled: boolean;
  /** An answer is on its way: Send shows it. */
  readonly sending: boolean;
  /** Words wait in the message box. They do not travel with a form; the form says they stayed. */
  readonly wordsStay: boolean;
  /** The machine has taken this form: what was kept for it is let go, so it can never come back under a reused place. */
  readonly taken?: boolean;
  readonly onSend: (reply: FormReply) => void;
  /** Words are typed in the message box and go with the answer: Send is on with nothing picked. (An older form only.) */
  readonly typed?: boolean | undefined;
  /** The arrow of the message box sends this form: no Send here. */
  readonly byArrow?: boolean | undefined;
  /** Told what stands in the fields, at first and on every change; nothing while nothing is answered. */
  readonly onReply?: ((reply: FormReply | undefined) => void) | undefined;
}

/** Tells the page the reply that stands in the fields now, and that there is none once they are gone. */
export function useTellReply<Reply>(
  reply: Reply | undefined,
  tell: ((reply: Reply | undefined) => void) | undefined,
): void {
  const now = JSON.stringify(reply);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `now` is the reply, compared by what it says
  useEffect(() => tell?.(reply), [now, tell]);
  useEffect(() => () => tell?.(undefined), [tell]);
}

/** Said under a field that holds what he had typed before: it is his, it was never sent, and he has not touched it now. */
export function FromBefore() {
  return (
    <p className="fy-ask-form__line" data-from-before="">
      from before
    </p>
  );
}

const shapeOf = (field: FormField) => {
  const labels = optionsOf(field);
  const details = new Map((field.options ?? []).map(option => [option.label, option.description]));
  const recommended = new Set((field.recommended ?? []).map(label => label.trim()));
  return { labels, details, recommended };
};

/** A text box that grows with its words, so nothing typed hides inside a scrolling box. */
function GrowBox({
  label,
  value,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (words: string) => void;
}) {
  const box = useRef<HTMLTextAreaElement | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `value` is what changes the height
  useLayoutEffect(() => {
    const target = box.current;
    if (target === null) return;
    target.style.height = 'auto';
    target.style.height = `${target.scrollHeight}px`;
  }, [value]);
  return (
    <Textarea
      aria-label={label}
      className="fy-ask-form__text"
      data-form-control=""
      disabled={disabled}
      onChange={event => onChange(event.currentTarget.value)}
      ref={box}
      rows={2}
      value={value}
    />
  );
}

/** One field's control, named by its question. */
export function Options({
  field,
  draft,
  label,
  disabled,
  change,
}: {
  readonly field: FormField;
  readonly draft: FormDraft;
  readonly label: string;
  readonly disabled: boolean;
  readonly change: (next: FormDraft) => void;
}) {
  const { labels, details, recommended } = shapeOf(field);
  // Own properties only: a field may be named `constructor` or `toString`, and an inherited function is never an answer.
  const held = Object.hasOwn(draft, field.id) ? draft[field.id] : undefined;
  if (field.type === 'text') {
    return (
      <GrowBox
        disabled={disabled}
        label={label}
        onChange={words => change(withAnswer(draft, field.id, words))}
        value={typeof held === 'string' ? held : ''}
      />
    );
  }
  if (field.type === 'yesno') {
    return (
      <fieldset aria-label={label} className="fy-ask-form__yesno">
        {YES_NO.map(word => {
          const on = held === word;
          return (
            <Button
              aria-pressed={on}
              className="fy-ask-form__yn"
              data-form-control=""
              data-on={on ? '' : undefined}
              data-recommended={recommended.has(word) ? '' : undefined}
              disabled={disabled}
              key={word}
              // Tapping the picked half again takes the pick back: a recommendation is never a decision made for him.
              onClick={() => change(withAnswer(draft, field.id, on ? undefined : word))}
              type="button"
              variant={on ? 'primary' : 'secondary'}
            >
              {on ? <Check aria-hidden="true" size={16} /> : null}
              {word}
              {recommended.has(word) ? <span className="fy-ask-form__tag">My pick</span> : null}
            </Button>
          );
        })}
      </fieldset>
    );
  }
  if (field.type === 'one' && labels.length >= DROP_DOWN_FROM) {
    return (
      <SelectBox
        className="fy-ask-form__select"
        disabled={disabled}
        label={label}
        onChange={value => change(withAnswer(draft, field.id, value === '' ? undefined : value))}
        options={labels.map(each => ({
          value: each,
          label: recommended.has(each) ? `${each} (my pick)` : each,
          ...(details.get(each) === undefined ? {} : { hint: details.get(each) as string }),
        }))}
        placeholder="Pick one"
        value={typeof held === 'string' ? held : ''}
      />
    );
  }
  const options = labels.map(each => ({
    id: each,
    title: each,
    ...(details.get(each) === undefined ? {} : { value: details.get(each) as string }),
    ...(recommended.has(each) ? { badge: 'My pick' } : {}),
  }));
  const groups = [{ id: field.id, label, options }];
  return field.type === 'one' ? (
    <ChoiceList
      disabled={disabled}
      groups={groups}
      label={label}
      mode="one"
      onChange={id => change(withAnswer(draft, field.id, id))}
      value={typeof held === 'string' ? held : null}
    />
  ) : (
    <ChoiceList
      disabled={disabled}
      groups={groups}
      label={label}
      mode="many"
      onChange={ids => change(withAnswer(draft, field.id, ids))}
      value={typeof held === 'string' ? [held] : (held ?? [])}
    />
  );
}

export function AskForm({
  fields,
  owner,
  keptKey,
  disabled,
  sending,
  wordsStay,
  taken = false,
  onSend,
  typed,
  byArrow = false,
  onReply,
}: AskFormProps) {
  const [raw, write] = useKept<string>(owner, keptKey, { persist: true });
  useEffect(() => {
    if (taken) write(() => '');
  }, [taken, write]);
  const restored = restoreDraft(fields, readKept(raw));
  const { draft, left, before } = restored;
  /** Words left by a reworded question go beside the draft; Remove takes one of them away for good. */
  const undo = useUndo();
  const latestFields = useRef(fields);
  latestFields.current = fields;
  // The answer was taken (it is the machine's now): there is no way back into a round that was sent.
  const clearUndo = undo.clear;
  useEffect(() => {
    if (taken) clearUndo();
  }, [taken, clearUndo]);
  const removeLeft = (gone: (typeof left)[number]): void => {
    // Undo adds back ONLY these words, to the form as it stands then: what he typed after the Remove stays.
    undo.hold(() => write(held => withLeftBack(latestFields.current, held, [gone])));
    write(() =>
      keepForm(
        fields,
        draft,
        left.filter(each => each !== gone),
        before,
      ),
    );
  };
  /** The words said once: the round was rewritten while answers were kept. */
  const [told, setTold] = useState(restored.changed);
  useEffect(() => {
    if (!restored.changed) return;
    setTold(true);
    // Kept as the new form, so another visit does not say it again.
    write(() => keepForm(fields, draft, left, before));
  }, [restored.changed, fields, draft, left, before, write]);
  const base = useId();
  const change = (next: FormDraft): void => write(() => keepForm(fields, next, left, untouched(before, draft, next)));
  const ids = new Set(fields.map(field => field.id));
  const orphans = left.filter(each => !ids.has(each.id));
  const count = answeredCount(fields, draft);
  /** One question to pick from: nothing to leave empty and nothing to count. */
  const onlyPick = fields.length === 1 && fields[0]?.type === 'one';
  const reply = formReply(fields, draft, before);
  useTellReply(count.answered === 0 ? undefined : reply, onReply);
  return (
    <div className="fy-ask-form" data-agenda-form="">
      {told ? (
        <p className="fy-ask-form__line" data-form-changed="" role="status">
          The form changed. Answers to questions that stayed the same are kept.
          {left.length > 0 ? ' What you had typed for the others is shown below.' : ''}
        </p>
      ) : null}
      {/* One question to pick from has nothing to leave empty. */}
      {onlyPick ? null : (
        <p className="fy-ask-form__line" data-form-hint="">
          Leave empty what you do not want to answer.
        </p>
      )}
      {fields.map(field => {
        const label = field.label;
        return (
          <div
            className="fy-ask-form__field"
            data-answered={isAnswered(field, draft) ? '' : undefined}
            data-form-field={field.id}
            key={field.id}
          >
            <div className="fy-ask-form__ask">
              <span className="fy-ask-form__label" id={`${base}-${field.id}`}>
                {label}
              </span>
              {isAnswered(field, draft) && field.type !== 'text' ? (
                <Button
                  aria-label={`Clear: ${label}`}
                  data-form-clear=""
                  disabled={disabled}
                  onClick={() => change(withAnswer(draft, field.id, undefined))}
                  size="sm"
                  type="button"
                  variant="quiet"
                >
                  Clear
                </Button>
              ) : null}
            </div>
            <Options change={change} disabled={disabled} draft={draft} field={field} label={label} />
            {before.includes(field.id) ? <FromBefore /> : null}
            {left
              .filter(each => each.id === field.id)
              .map(each => (
                <LeftBlock
                  key={`${each.id}\u0000${each.question}\u0000${each.answer}`}
                  onRemove={() => removeLeft(each)}
                  words={each}
                />
              ))}
          </div>
        );
      })}
      {orphans.map(each => (
        <LeftBlock
          key={`${each.id}\u0000${each.question}\u0000${each.answer}`}
          onRemove={() => removeLeft(each)}
          words={each}
        />
      ))}
      {undo.line}
      <div className="fy-ask-form__foot">
        <p className="fy-ask-form__count" data-form-count="" role="status">
          {onlyPick && byArrow ? null : `${count.answered} of ${count.total} answered`}
          {count.answered === 0 && typed !== true && !byArrow
            ? typed === undefined
              ? '. Answer one to send.'
              : '. Answer at least one, or write something.'
            : ''}
        </p>
        {wordsStay ? (
          <p className="fy-ask-form__line" data-form-words="">
            Your words in the message box are not sent with a form. They stay there.
          </p>
        ) : null}
        {byArrow ? null : (
          <Button
            busy={sending}
            className="fy-ask-form__send"
            data-form-send=""
            disabled={disabled || (count.answered === 0 && typed !== true)}
            onClick={() => {
              if (!disabled && !sending && (count.answered > 0 || typed === true)) onSend(reply);
            }}
            type="button"
            variant="primary"
          >
            Send
          </Button>
        )}
      </div>
    </div>
  );
}
