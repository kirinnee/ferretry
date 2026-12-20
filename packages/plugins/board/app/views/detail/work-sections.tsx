/**
 * THE WORK SECTIONS OF A TASK'S DETAIL: the triage record, the spec with its versions and the owner's yes, the review rounds and the
 * watch. Each draws one fact the daemon already holds (`work-detail.ts` words them); none decides anything. The one control is the
 * yes on a spec that waits for the OWNER: it makes the same call the agenda's answer makes (`POST .../spec/approve`), and the
 * daemon refuses it unless the caller may say yes, so a refusal is shown as the daemon's own sentence and the button stays.
 */

import { Check } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import type { BoardResult, TaskView, WorkSpecResponse } from '../../../contract/index.ts';
import type { BoardWriteError } from '../../lib/board-client.ts';
import { specApprovalRefusal } from '../../lib/board-client.ts';
import {
  type FactRow,
  type FindingLine,
  type RoundsView,
  type SpecView,
  type TriageView,
  type WatchView,
} from '../../lib/work-detail.ts';
import { DetailSection, Prose } from './board-detail-sections.tsx';

/** Labelled facts: a word, then its value, one pair per line. */
function Facts({ rows, label }: { readonly rows: readonly FactRow[]; readonly label: string }) {
  return (
    <dl aria-label={label} className="fy-work-facts">
      {rows.map(row => (
        <div className="fy-work-facts__row" key={row.label}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function TriageSection({ view }: { readonly view: TriageView }) {
  const open = view.assumptions.filter(assumption => assumption.status === 'open');
  return (
    <DetailSection id="triage" title="Triage">
      <Facts label="Triage record" rows={view.facts} />
      <ul aria-label="The six questions" className="fy-work-list" data-list="questions">
        {view.questions.map(question => (
          <li className="fy-work-list__item" data-answer={question.yes ? 'yes' : 'no'} key={question.text}>
            <span className="fy-work-tag" data-tone={question.yes ? 'ok' : 'warn'}>
              {question.yes ? 'yes' : 'no'}
            </span>
            <span>{question.text}</span>
          </li>
        ))}
      </ul>
      {view.assumptions.length === 0 ? (
        <p className="fy-board-detail__quiet">No assumptions were written down.</p>
      ) : (
        <>
          <p className="fy-board-detail__quiet" data-assumptions="">
            Assumptions: {open.length} open of {view.assumptions.length}
          </p>
          <ul aria-label="Assumptions" className="fy-work-list" data-list="assumptions">
            {view.assumptions.map(assumption => (
              <li className="fy-work-list__item" data-status={assumption.status} key={assumption.text}>
                <span
                  className="fy-work-tag"
                  data-tone={assumption.status === 'open' ? (assumption.blocking ? 'warn' : 'quiet') : 'ok'}
                >
                  {assumption.status === 'settled' ? 'settled' : assumption.blocking ? 'blocking' : 'open'}
                </span>
                <span>{assumption.text}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </DetailSection>
  );
}

/** The yes on a spec: pending, a refusal in the daemon's words, or done (the task then says approved). */
function ApproveSpec({
  version,
  onApprove,
}: {
  readonly version: number;
  readonly onApprove: (version: number) => Promise<BoardResult<WorkSpecResponse, BoardWriteError>>;
}) {
  const [state, setState] = useState<{ readonly pending: boolean; readonly refusal: string | null }>({
    pending: false,
    refusal: null,
  });
  const press = (): void => {
    setState({ pending: true, refusal: null });
    onApprove(version).then(
      answer => setState({ pending: false, refusal: answer.ok ? null : specApprovalRefusal(answer.error) }),
      () => setState({ pending: false, refusal: 'The yes was not saved: the machine did not answer.' }),
    );
  };
  return (
    <div className="fy-work-approve">
      <button className="kt-btn" data-variant="primary" disabled={state.pending} onClick={press} type="button">
        <Check aria-hidden="true" size={12} /> {state.pending ? 'Saving…' : `Approve version ${String(version)}`}
      </button>
      {state.refusal === null ? null : (
        <p
          className="fy-work-approve__refusal"
          // A refusal that lands below the fold on a phone is brought into view: the button then reads as refused.
          ref={node => node?.scrollIntoView?.({ block: 'nearest' })}
          role="alert"
        >
          {state.refusal}
        </p>
      )}
    </div>
  );
}

function SpecSection({
  task,
  view,
  onApprove,
}: {
  readonly task: Pick<TaskView, 'id' | 'terms'>;
  readonly view: SpecView;
  readonly onApprove: (version: number) => Promise<BoardResult<WorkSpecResponse, BoardWriteError>>;
}) {
  return (
    <DetailSection count={view.versions.length} id="spec" title="Spec">
      <p className="fy-work-state" data-state={view.state}>
        <span
          className="fy-work-tag"
          data-tone={
            view.state === 'approved' || view.state === 'needs-no-yes'
              ? 'ok'
              : view.state === 'unknown'
                ? 'quiet'
                : 'accent'
          }
        >
          version {view.version}
        </span>{' '}
        {view.stateText}
        {view.boundCrossed ? ' · it moved a bound the approved one had' : ''}
      </p>
      {view.canApprove ? <ApproveSpec onApprove={onApprove} version={view.version} /> : null}
      {view.markdown === null ? (
        <p className="fy-board-detail__quiet">The text of version {view.version} is not on this read.</p>
      ) : (
        <Prose docKey={`task:${task.id}:spec:${String(view.version)}`} terms={task.terms} text={view.markdown} />
      )}
      <ol aria-label="Spec versions" className="fy-work-list" data-list="versions" reversed>
        {view.versions.map(line => (
          <li className="fy-work-list__item" data-current={line.current ? '' : undefined} key={line.version}>
            <span className="fy-work-tag" data-tone={line.current ? 'accent' : 'quiet'}>
              v{line.version}
              {line.current ? ' · current' : ''}
            </span>
            <span>
              {[line.approval, ...line.notes].filter(part => part !== null).join(' · ') ||
                'no record in this history window'}
            </span>
          </li>
        ))}
      </ol>
    </DetailSection>
  );
}

function Findings({
  title,
  lines,
  kind,
}: {
  readonly title: string;
  readonly lines: readonly FindingLine[];
  readonly kind: string;
}) {
  if (lines.length === 0) return null;
  return (
    <>
      <h4 className="fy-work-subheading">
        {title} <span className="fy-board-detail__count">{lines.length}</span>
      </h4>
      <ul aria-label={title} className="fy-work-list" data-list={kind}>
        {lines.map(line => (
          <li className="fy-work-list__item fy-work-finding" data-severity={line.severity} key={line.id}>
            <span
              className="fy-work-tag"
              data-tone={line.severity === 'high' ? 'err' : line.severity === 'medium' ? 'warn' : 'quiet'}
            >
              {line.severity}
            </span>
            <span>
              {line.text}
              <span className="fy-work-finding__why">
                {[line.lens, line.where, line.why].filter(part => part !== null).join(' · ')}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

function RoundsSection({ view }: { readonly view: RoundsView }) {
  return (
    <DetailSection id="rounds" title="Review rounds">
      {view.empty ? <p className="fy-board-detail__quiet">No review round has started on this task.</p> : null}
      {view.run === null ? null : (
        <p className="fy-work-state" data-run={view.run.state}>
          <span
            className="fy-work-tag"
            data-tone={view.run.state === 'passed' ? 'ok' : view.run.state === 'tripped' ? 'err' : 'accent'}
          >
            {view.run.state}
          </span>{' '}
          {view.run.text}
          {view.run.reason === null ? '' : `: ${view.run.reason}`}
        </p>
      )}
      {view.round === null ? null : (
        <p className="fy-board-detail__quiet" data-round="">
          Round {view.round.n} of {view.round.total} · {view.round.state}
          {view.round.head === null ? '' : ` · head ${view.round.head}`}
          {view.round.missed ? ' · missed (costs no round)' : ''}
          {view.rulings === 0 ? '' : ` · ${view.rulings} ruled “does not block”`}
        </p>
      )}
      {view.verdicts.length === 0 ? null : (
        <ul aria-label="Verdicts" className="fy-work-list" data-list="verdicts">
          {view.verdicts.map(verdict => (
            <li className="fy-work-list__item" key={verdict.reviewer}>
              <span className="fy-work-tag" data-tone={verdict.verdict === 'ready' ? 'ok' : 'warn'}>
                {verdict.verdict}
              </span>
              <span>{verdict.reviewer}</span>
            </li>
          ))}
        </ul>
      )}
      <Findings kind="needs" lines={view.needs} title="Needs" />
      <Findings kind="verify" lines={view.verify} title="To verify" />
      <Findings kind="notes" lines={view.notes} title="Notes" />
    </DetailSection>
  );
}

function WatchSection({ view }: { readonly view: WatchView }) {
  return (
    <DetailSection id="watch" title="Watch">
      <Facts label="Watch" rows={view.facts} />
      {view.recent.length === 0 ? null : (
        <ul aria-label="Recent checks" className="fy-work-list" data-list="checks">
          {view.recent.slice(0, 8).map((check, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the log is newest first and carries no id
            <li className="fy-work-list__item" key={at}>
              <span className="fy-work-tag" data-tone={check.outcome === 'wake' ? 'warn' : 'quiet'}>
                {check.outcome}
              </span>
              <span>
                {check.when === '' ? '' : `${check.when} ago · `}
                {check.reason}
              </span>
            </li>
          ))}
        </ul>
      )}
    </DetailSection>
  );
}

export interface WorkSectionsProps {
  readonly task: Pick<TaskView, 'id' | 'terms'>;
  readonly triage: TriageView | null;
  readonly spec: SpecView | null;
  readonly rounds: RoundsView | null;
  readonly watch: WatchView | null;
  readonly onApprove: (version: number) => Promise<BoardResult<WorkSpecResponse, BoardWriteError>>;
}

/** The four sections in reading order; each is absent when the task has nothing of it. */
export function WorkSections({ task, triage, spec, rounds, watch, onApprove }: WorkSectionsProps): ReactNode {
  return (
    <>
      {triage === null ? null : <TriageSection view={triage} />}
      {spec === null ? null : <SpecSection onApprove={onApprove} task={task} view={spec} />}
      {rounds === null ? null : <RoundsSection view={rounds} />}
      {watch === null ? null : <WatchSection view={watch} />}
    </>
  );
}
