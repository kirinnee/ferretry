/**
 * What a LIMITED device (one that reads and chats and answers nothing) sees of an item's own parts: every step of a to-do whole, with what is
 * ticked, and every question and text of a long form, as plain words. Nothing here can be pressed and nothing sends.
 */
import { doneCount, type ItemPageView } from '../../../lib/item-page.ts';
import { WorkProse } from '../../../shell.ts';
import type { AgendaRound } from '../../../lib/agenda-round.ts';

export const READ_HERE_LINE = 'You can read this here.';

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
          <li
            className="fy-item__step"
            data-done={isDone(step.id) ? '' : undefined}
            data-step={step.id}
            key={step.id}
          >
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

export function ItemSectionsRead({ read, page }: { readonly read: AgendaRound; readonly page: ItemPageView }) {
  return (
    <div className="fy-item__sections" data-item-sections-read="">
      {page.sections.map(section => (
        <section className="fy-item__section" data-section={section.id} key={section.id}>
          <h3 className="fy-item__sectionTitle">{section.title}</h3>
          <WorkProse docKey={`agenda:${read.id}:section:${section.id}`} text={section.body} />
        </section>
      ))}
      <p className="fy-item__line" data-item-read-here="">
        {READ_HERE_LINE}
      </p>
    </div>
  );
}
