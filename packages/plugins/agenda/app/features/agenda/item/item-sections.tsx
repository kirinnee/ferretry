/**
 * THE SECTIONS OF A LONG FORM: each question has its own words (a title and a body) and, right under them, its answer: the field control
 * a form uses, so a field looks and works the same here. Nothing is required: "3 of 5 answered" and Send goes with what is answered.
 * What is picked is kept on this device with the page's other kept words, as a form's is.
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
} from '../../../lib/form-values.ts';
import type { ItemPageView } from '../../../lib/item-page.ts';
import { Button, WorkProse } from '../../../shell.ts';
import { Options } from '../ask-form.tsx';

export function ItemSections({
  read,
  page,
  owner,
  disabled,
  pressed,
  onAnswer,
}: {
  readonly read: AgendaRound;
  readonly page: ItemPageView;
  readonly owner: object;
  readonly disabled: boolean;
  readonly pressed: string | null;
  readonly onAnswer: (round: AgendaRound, reply: AgendaRoundReply) => void;
}) {
  const fields: readonly FormField[] = read.action.type === 'form' ? read.action.fields : [];
  const [raw, write] = useKept<string>(owner, `item:${read.id}`);
  const restored = restoreDraft(fields, readKept(raw));
  const { draft } = restored;
  const [told, setTold] = useState(restored.changed);
  useEffect(() => {
    if (!restored.changed) return;
    setTold(true);
    write(() => keepForm(fields, draft));
  }, [restored.changed, fields, draft, write]);
  const base = useId();
  const change = (next: FormDraft): void => write(() => keepForm(fields, next));
  const count = answeredCount(fields, draft);
  return (
    <div className="fy-item__sections" data-item-sections="">
      {told ? (
        <p className="fy-item__line" data-form-changed="" role="status">
          The form changed. Answers to fields that stayed the same are kept.
        </p>
      ) : null}
      {page.sections.map(section => {
        const field = fields.find(each => each.id === section.id);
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
            {field === undefined ? null : (
              <div className="fy-item__answer">
                <Options change={change} disabled={disabled} draft={draft} field={field} label={field.label} />
              </div>
            )}
          </section>
        );
      })}
      {fields.length === 0 ? null : (
        <div className="fy-item__foot">
          <p className="fy-item__count" data-item-count="" role="status">
            {count.answered} of {count.total} answered
          </p>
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
