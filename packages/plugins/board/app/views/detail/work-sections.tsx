/**
 * WHAT TRIAGE DECIDED, AND WHAT STANDS UNDER A SPEC: why it asks for a yes and its versions. (The spec's text and its button are
 * `spec-document.tsx`; the review rounds and the watch are Loops' own panel in the `card.detail` slot.) Each draws one fact the daemon already
 * holds (`work-detail.ts` words them); none decides anything. The one control is the yes on a spec that waits for the OWNER: it makes the same
 * call the agenda's answer makes (`POST .../spec/approve`), and the daemon refuses it unless the caller may say yes, so a refusal is shown as
 * the daemon's own sentence and the button stays.
 */

import { Check } from 'lucide-react';
import { useState } from 'react';
import type { BoardResult } from '../../../contract/index.ts';
import type { BoardWriteError } from '../../lib/board-client.ts';
import { STILL_SAVING, useStillSaving } from '../../hooks/use-still-saving.ts';
import { specApprovalRefusal } from '../../lib/board-client.ts';
import type { FactRow, SpecView, TriageView } from '../../lib/work-detail.ts';
import { DetailSection } from './board-detail-sections.tsx';

/** The shared badge's tones: `quiet` is the plain badge (no tone). */
const tone = (name: 'ok' | 'warn' | 'err' | 'accent' | 'quiet'): 'ok' | 'warn' | 'err' | 'accent' | undefined =>
  name === 'quiet' ? undefined : name;

/** Labelled facts: a word, then its value, one pair per line. */
export function Facts({ rows, label }: { readonly rows: readonly FactRow[]; readonly label: string }) {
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

export function TriageSection({ view }: { readonly view: TriageView }) {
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

/**
 * A refusal that lands below the fold on a phone is brought into view: the button then reads as refused. Made once, so React calls it when
 * the sentence appears and not at every drawing, which would pull a reader back who has scrolled on.
 */
const bringIntoView = (node: Element | null): void => node?.scrollIntoView?.({ block: 'nearest' });

/** The yes on a spec: pending, a refusal in the daemon's words, or done (the task then says approved). */
export function ApproveSpec({
  version,
  onApprove,
  note,
  waits,
  unread = false,
}: {
  readonly version: number;
  /** The text the yes is for does not stand on the page whole, or not yet: the button is there and takes no press. Asked of every host. */
  readonly waits: boolean;
  /** The end of the text was not in sight yet: the button says so and takes no press. */
  readonly unread?: boolean;
  /** Words beside the button: what the yes starts (the money sentence of a make task). */
  readonly note?: string;
  readonly onApprove: (version: number) => Promise<BoardResult<unknown, BoardWriteError>>;
}) {
  const [state, setState] = useState<{ readonly pending: boolean; readonly refusal: string | null }>({
    pending: false,
    refusal: null,
  });
  const still = useStillSaving(state.pending);
  /** As wide as it was when it was pressed: "Saving…" is shorter, and a narrower button moves up into the row above. */
  const [width, setWidth] = useState(0);
  const press = (event: { readonly currentTarget: HTMLElement }): void => {
    setWidth(event.currentTarget.getBoundingClientRect().width);
    setState({ pending: true, refusal: null });
    const refused = (sentence: string | null): void => setState({ pending: false, refusal: sentence });
    onApprove(version).then(
      answer => refused(answer.ok ? null : specApprovalRefusal(answer.error)),
      () => refused('The yes was not saved: the machine did not answer.'),
    );
  };
  return (
    <div className="fy-work-approve">
      <button
        className="kt-btn"
        data-variant="primary"
        disabled={state.pending || waits || unread}
        onClick={press}
        style={state.pending ? { minWidth: width } : undefined}
        type="button"
      >
        {unread ? null : <Check aria-hidden="true" size={12} />}{' '}
        {state.pending
          ? still
            ? STILL_SAVING
            : 'Saving…'
          : unread
            ? 'Read to the end first'
            : `Approve version ${String(version)}`}
      </button>
      {note === undefined ? null : <p className="fy-work-approve__note">{note}</p>}
      {state.refusal === null ? null : (
        <p className="fy-work-approve__refusal" ref={bringIntoView} role="alert">
          {state.refusal}
        </p>
      )}
    </div>
  );
}

/** Under the text of a spec: why it asks for a yes, and every version there was. */
export function SpecVersions({ view }: { readonly view: SpecView }) {
  return (
    <DetailSection count={view.versions.length} id="versions" title="Versions">
      {view.reasons.length === 0 ? null : (
        <ul aria-label="Why approval is needed" className="fy-work-list">
          {view.reasons.map(reason => (
            <li className="fy-board-detail__quiet" key={reason.code}>
              {reason.text}
            </li>
          ))}
        </ul>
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
