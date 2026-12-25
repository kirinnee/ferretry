/**
 * What a LIMITED device (one that reads and chats and answers nothing) sees of an item's own parts: every step of a to-do whole, with what is
 * ticked, and every question and text of a long form, as plain words. Nothing here can be pressed and nothing sends.
 */
import type { FormField } from '../../../lib/form-values.ts';
import { doneCount, type ItemPageView } from '../../../lib/item-page.ts';
import { WorkProse } from '../../../shell.ts';
import type { AgendaRound } from '../../../lib/agenda-round.ts';

const READ_HERE_LINE = 'You can read this here.';

export function ItemStepsRead({
  read,
  page,
  isDone,
}: {
  readonly read: AgendaRound;
  readonly page: ItemPageView;
  readonly isDone: (step: string) => boolean;
}) {
  return (
    <section aria-label="Steps" className="fy-item__steps" data-item-steps-read="">
      <ul className="fy-item__stepList">
        {page.steps.map(step => (
          <li className="fy-item__step" data-done={isDone(step.id) ? '' : undefined} data-step={step.id} key={step.id}>
            <span aria-hidden="true" className="fy-item__mark">
              {isDone(step.id) ? '✓' : '○'}
            </span>
            <span className="fy-item__stepText">
              {step.text}
              <span className="sr-only">{isDone(step.id) ? ' (done)' : ' (not done)'}</span>
            </span>
            {step.detail === undefined ? null : (
              <div className="fy-item__stepDetail">
                <WorkProse docKey={`agenda:${read.id}:step:${step.id}`} text={step.detail} />
              </div>
            )}
          </li>
        ))}
      </ul>
      <div className="fy-item__foot">
        <p className="fy-item__count" data-item-count="" role="status">
          {doneCount(page.steps, isDone)}
        </p>
        <p className="fy-item__line" data-item-read-here="">
          {READ_HERE_LINE}
        </p>
      </div>
    </section>
  );
}

/** The words a yes/no question offers, as the form draws them. */
const YES_NO_WORDS = ['Yes', 'No'] as const;

/** What a question offers, as plain lines: each option's label and what picking it means. Nothing here can be pressed. */
function OptionsRead({ field }: { readonly field: FormField }) {
  const options =
    field.type === 'yesno'
      ? YES_NO_WORDS.map(label => ({ label, detail: undefined as string | undefined }))
      : (field.options ?? []).map(option => ({ label: option.label, detail: option.description }));
  if (options.length === 0) return null;
  return (
    <ul className="fy-item__optionList" data-field-options={field.id}>
      {options.map(option => (
        <li key={option.label}>
          <strong>{option.label}</strong>
          {option.detail === undefined || option.detail === '' ? null : <span> {option.detail}</span>}
        </li>
      ))}
    </ul>
  );
}

/** One question as plain words: its label (unless `titled` already says it), the options it offers, and which is my pick. */
function FieldRead({ field, titled }: { readonly field: FormField; readonly titled?: string }) {
  return (
    <>
      {field.label === titled ? null : (
        <p className="fy-item__fieldLabel" data-item-field-label="">
          {field.label}
        </p>
      )}
      <OptionsRead field={field} />
      {field.recommended === undefined ? null : (
        <p className="fy-item__line" data-field-pick="">
          My pick: {field.recommended.join(', ')}
        </p>
      )}
    </>
  );
}

/**
 * The questions of a form, whole: each label and the options it offers (and which are my pick), as plain words, for a device that reads and
 * chats and answers nothing. No field, no button, nothing leaves from here.
 */
export function FieldsRead({ fields }: { readonly fields: readonly FormField[] }) {
  if (fields.length === 0) return null;
  return (
    <div className="fy-item__fields" data-fields-read="">
      {fields.map(field => (
        <section className="fy-item__field" data-field={field.id} key={field.id}>
          <FieldRead field={field} />
        </section>
      ))}
    </div>
  );
}

export function ItemSectionsRead({
  read,
  page,
  fields = [],
}: {
  readonly read: AgendaRound;
  readonly page: ItemPageView;
  /** The form's questions: a section's own question shows the options it offers under its words. */
  readonly fields?: readonly FormField[];
}) {
  return (
    <div className="fy-item__sections" data-item-sections-read="">
      {page.sections.map(section => (
        <section className="fy-item__section" data-section={section.id} key={section.id}>
          <h3 className="fy-item__sectionTitle">{section.title}</h3>
          <WorkProse docKey={`agenda:${read.id}:section:${section.id}`} text={section.body} />
          {(() => {
            const field = fields.find(each => each.id === section.id);
            return field === undefined ? null : <FieldRead field={field} titled={section.title} />;
          })()}
        </section>
      ))}
      <p className="fy-item__line" data-item-read-here="">
        {READ_HERE_LINE}
      </p>
    </div>
  );
}
