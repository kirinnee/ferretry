/**
 * THE WORK SECTIONS OF A TASK'S DETAIL: the triage record, and the spec with its versions and the owner's yes. (The review rounds
 * and the watch are Loops' own panel in the `card.detail` slot.) Each draws one fact the daemon already holds (`work-detail.ts` words them); none decides anything. The one control is the
 * yes on a spec that waits for the OWNER: it makes the same call the agenda's answer makes (`POST .../spec/approve`), and the
 * daemon refuses it unless the caller may say yes, so a refusal is shown as the daemon's own sentence and the button stays.
 */

import { Check } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import {
  ROUNDS_STOPS,
  roundsStops,
  type RoundMoneyAllowance,
  type BoardResult,
  type TaskView,
  type WorkSpecResponse,
} from '../../../contract/index.ts';
import type { BoardWriteError } from '../../lib/board-client.ts';
import { specApprovalRefusal } from '../../lib/board-client.ts';
import type { FactRow, SpecView, TriageView } from '../../lib/work-detail.ts';
import { DetailSection, Prose } from './board-detail-sections.tsx';

/** The shared badge's tones: `quiet` is the plain badge (no tone). */
const tone = (name: 'ok' | 'warn' | 'err' | 'accent' | 'quiet'): 'ok' | 'warn' | 'err' | 'accent' | undefined =>
  name === 'quiet' ? undefined : name;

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
            <span className="kt-badge" data-tone={tone(question.yes ? 'ok' : 'warn')}>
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
                  className="kt-badge"
                  data-tone={tone(assumption.status === 'open' ? (assumption.blocking ? 'warn' : 'quiet') : 'ok')}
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
export function ApproveSpec({
  version,
  onApprove,
  onRefusal,
  note,
  money,
}: {
  readonly version: number;
  /** Words beside the button: what the yes starts (the money sentence of a make task). */
  readonly note?: string;
  readonly money?: RoundMoneyAllowance;
  readonly onApprove: (version: number, maxUsd?: number) => Promise<BoardResult<WorkSpecResponse, BoardWriteError>>;
  /**
   * Told the refusal's sentence (and `null` when a new press starts) INSTEAD of drawing it here: a host whose button can go away once the
   * state is read again (the Decisions row) keeps the sentence itself, so the owner still reads why.
   */
  readonly onRefusal?: (sentence: string | null) => void;
}) {
  const [state, setState] = useState<{ readonly pending: boolean; readonly refusal: string | null }>({
    pending: false,
    refusal: null,
  });
  const lift = money?.requestedUsd !== undefined && money.requestedUsd > money.settingUsd;
  const press = (useSetting = false): void => {
    setState({ pending: true, refusal: null });
    onRefusal?.(null);
    const refused = (sentence: string | null): void => {
      if (onRefusal === undefined) setState({ pending: false, refusal: sentence });
      else {
        setState({ pending: false, refusal: null });
        onRefusal(sentence);
      }
    };
    onApprove(version, useSetting ? undefined : money?.requestedUsd).then(
      answer => refused(answer.ok ? null : specApprovalRefusal(answer.error)),
      () => refused('The yes was not saved: the machine did not answer.'),
    );
  };
  return (
    <div className="fy-work-approve">
      <button className="kt-btn" data-variant="primary" disabled={state.pending} onClick={() => press()} type="button">
        <Check aria-hidden="true" size={12} /> {state.pending ? 'Saving…' : `Approve version ${String(version)}`}
      </button>
      {lift ? (
        <button className="kt-btn" disabled={state.pending} onClick={() => press(true)} type="button">
          Approve with ${money.settingMaximumUsd.toFixed(2)}
        </button>
      ) : null}
      {lift ? (
        <p className="fy-work-approve__note">
          The spec asks for ${money.requestedUsd?.toFixed(2)}, more than the usual ${money.settingUsd.toFixed(2)}:
          confirm with your passkey. The day limits still apply. Raise the usual amount in Settings and you are not
          asked each time.
        </p>
      ) : null}
      {money === undefined && note === undefined ? null : (
        <p className="fy-work-approve__note">{money === undefined ? note : roundsStops(money)}</p>
      )}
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
  readonly task: Pick<TaskView, 'id' | 'terms' | 'work'>;
  readonly view: SpecView;
  readonly onApprove: (version: number, maxUsd?: number) => Promise<BoardResult<WorkSpecResponse, BoardWriteError>>;
}) {
  return (
    <DetailSection count={view.versions.length} id="spec" title="Spec">
      <p className="fy-work-state" data-state={view.state}>
        <span
          className="kt-badge"
          data-tone={tone(
            view.state === 'approved' || view.state === 'needs-no-yes'
              ? 'ok'
              : view.state === 'unread' || view.state === 'none'
                ? 'quiet'
                : 'accent',
          )}
        >
          version {view.version}
        </span>{' '}
        {view.stateText}
        {view.boundCrossed ? ' · it moved a bound the approved one had' : ''}
      </p>
      {view.reasons.length === 0 ? null : (
        <ul aria-label="Why approval is needed" className="fy-work-list">
          {view.reasons.map(reason => (
            <li className="fy-board-detail__quiet" key={reason.code}>
              {reason.text}
            </li>
          ))}
        </ul>
      )}
      {view.canApprove ? (
        <ApproveSpec
          money={view.money}
          note={task.work?.kind === 'make' ? ROUNDS_STOPS : undefined}
          onApprove={onApprove}
          version={view.version}
        />
      ) : null}
      {!view.canApprove && view.money !== undefined ? (
        <p className="fy-work-approve__note">
          {roundsStops(view.money, view.moneyAtSetting === true, view.state === 'approved')}
        </p>
      ) : null}
      {view.markdown === null ? (
        <p className="fy-board-detail__quiet">The text of version {view.version} is not on this read.</p>
      ) : (
        <Prose docKey={`task:${task.id}:spec:${String(view.version)}`} terms={task.terms} text={view.markdown} />
      )}
      <ol aria-label="Spec versions" className="fy-work-list" data-list="versions" reversed>
        {view.versions.map(line => (
          <li className="fy-work-list__item" data-current={line.current ? '' : undefined} key={line.version}>
            <span className="kt-badge" data-tone={tone(line.current ? 'accent' : 'quiet')}>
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

export interface WorkSectionsProps {
  readonly task: Pick<TaskView, 'id' | 'terms' | 'work'>;
  readonly triage: TriageView | null;
  readonly spec: SpecView | null;
  readonly onApprove: (version: number, maxUsd?: number) => Promise<BoardResult<WorkSpecResponse, BoardWriteError>>;
}

/** The two sections in reading order; each is absent when the task has nothing of it. */
export function WorkSections({ task, triage, spec, onApprove }: WorkSectionsProps): ReactNode {
  return (
    <>
      {triage === null ? null : <TriageSection view={triage} />}
      {spec === null ? null : <SpecSection onApprove={onApprove} task={task} view={spec} />}
    </>
  );
}
