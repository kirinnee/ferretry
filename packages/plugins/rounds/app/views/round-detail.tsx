import { AskIdSchema, askBuzzPath } from '@ferretry/core-asks/contract/v2';
import { useOptionalRouter, useRead } from '@ferretry/app';
import { Button, RouteLink, useNow } from '@ferretry/app/ui';
import { endpointsClient, type PanelProps, type PluginClient } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import {
  type Finding,
  type RoundDetail,
  classifyWithReason,
  isSmallNote,
  stepBackLine,
} from '@ferretry/plugin-loops/contract';
import { LoopsEndpoints } from '../../contract/index.ts';
import { ageLabel, runText, watchFacts } from '../lib/detail-view.ts';

function Findings({
  title,
  lines,
  blocking = false,
}: {
  readonly title: string;
  readonly lines: readonly Finding[];
  /** The lines are needs or to be verified: their reason is not the small one even when an earlier need now comes back called low. */
  readonly blocking?: boolean;
}) {
  if (lines.length === 0) return null;
  return (
    <>
      <h4 className="fy-round-detail__subheading">
        {title} <span className="kt-badge">{lines.length}</span>
      </h4>
      <ul aria-label={title} className="fy-round-detail__list">
        {lines.map(line => (
          <li key={line.id}>
            <span
              className="kt-badge"
              data-tone={line.severity === 'high' ? 'err' : line.severity === 'medium' ? 'warn' : undefined}
            >
              {line.severity}
            </span>
            <span>
              {line.text}
              <span className="fy-round-detail__quiet">
                {[
                  line.lens,
                  line.file === undefined ? null : `${line.file}${line.line === undefined ? '' : `:${line.line}`}`,
                  classifyWithReason(line, blocking).reason,
                ]
                  .filter(part => part !== null)
                  .join(' · ')}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** `/d/<daemon>` for the machine the address bar is under (the page this panel is drawn on), or '' where it is under none. */
export const inMachine = (path: string): string => {
  const pathname = (globalThis as { readonly location?: { readonly pathname?: string } }).location?.pathname ?? '';
  const match = /^\/d\/([^/]+)(?:\/|$)/u.exec(pathname);
  return match === null ? path : `/d/${match[1]}${path}`;
};

/** The breaker's agenda item on THIS machine: a tap goes through the shell's router (a plain `RouteLink` with no router is inert). */
function InboxLink({ askId }: { readonly askId: string }): ReactNode {
  const router = useOptionalRouter();
  return (
    <RouteLink
      className="fy-round-detail__link"
      onNavigate={to => router?.navigate(to)}
      to={inMachine(askBuzzPath('', AskIdSchema.parse(askId.slice(1))))}
    >
      {askId}
    </RouteLink>
  );
}

/** A sentence with `commands` in backticks: the commands are set in code, and no backtick is shown. */
const commandWords = (sentence: string): ReactNode =>
  sentence.split('`').map((part, index) => (index % 2 === 1 ? <code key={part}>{part}</code> : part));

/** The panel's read-only sections; a task with neither rounds nor a watch contributes no DOM. */
export function RoundDetailSections({
  detail,
  now,
}: {
  readonly detail: RoundDetail;
  readonly now: number;
}): ReactNode {
  if (detail.run === null && detail.round === null && detail.watch === null) return null;
  const { run, round, watch, judge, breaker } = detail;
  return (
    <div className="fy-round-detail">
      {run === null && round === null ? null : (
        <section aria-label="Review rounds" data-section="rounds">
          <h3>Review rounds</h3>
          {run === null ? null : (
            <p data-run={run.state}>
              <span
                className="kt-badge"
                data-tone={run.state === 'passed' ? 'ok' : run.state === 'tripped' ? 'err' : 'accent'}
              >
                {run.state}
              </span>{' '}
              {runText(run.state)}
              {run.reason === null || run.reason === '' ? '' : `: ${run.reason}`}
              {detail.headStatus === null ? '' : ` · ${detail.headStatus}`}
            </p>
          )}
          {round === null ? null : (
            <p data-round="">
              Round {round.n} of {round.total} · {round.state}
              {round.headSha === null ? '' : ` · head ${round.headSha.slice(0, 7)}`}
              {round.missed ? ' · missed (costs no round)' : ''}
              {detail.rulings === 0 ? '' : ` · ${detail.rulings} ruled “does not block”`}
            </p>
          )}
          {detail.stepBack === null ? null : (
            <p data-step-back={detail.stepBack.decision}>
              <span className="kt-badge" data-tone="accent">
                step back
              </span>{' '}
              {stepBackLine(detail.stepBack.afterRound, detail.stepBack)}
              <span className="fy-round-detail__quiet">{detail.stepBack.why}</span>
            </p>
          )}
          {detail.verdicts.length === 0 ? null : (
            <ul aria-label="Verdicts that count now" className="fy-round-detail__list">
              {detail.verdicts.map(verdict => (
                <li key={verdict.reviewer}>
                  <span className="kt-badge" data-tone={verdict.verdict === 'ready' ? 'ok' : 'warn'}>
                    {verdict.verdict}
                  </span>
                  <span>{verdict.reviewer}</span>
                </li>
              ))}
            </ul>
          )}
          <Findings title="Needs" lines={detail.needs} blocking />
          <Findings title="To verify" lines={detail.verify} blocking />
          <Findings title="Notes" lines={detail.notes.filter(note => !isSmallNote(note))} />
          <Findings title="Small notes, not fixed" lines={detail.notes.filter(isSmallNote)} />
          {judge === null ? null : (
            <section aria-label="Judge outcome">
              <h4 className="fy-round-detail__subheading">
                {run?.state === 'active' ? 'Judge outcome' : 'Recorded judge outcome'}
              </h4>
              <p>
                <span
                  className="kt-badge"
                  data-tone={judge.outcome === 'pass' ? 'ok' : judge.outcome === 'stop' ? 'err' : 'warn'}
                >
                  {judge.outcome}
                </span>
                {judge.outcome === 'waiting' || judge.outcome === 'stopped' || judge.outcome === 'tripped'
                  ? ` · ${judge.reason}`
                  : judge.outcome === 'stop'
                    ? ` · ${judge.reason.message}`
                    : judge.outcome === 'another-round'
                      ? ` · round ${String(judge.round)} on ${judge.head.slice(0, 7)}`
                      : ''}
              </p>
              {judge.outcome === 'another-round' ? (
                <>
                  <ul className="fy-round-detail__list">
                    {judge.reasons.map(reason => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                  <p>Now: {judge.waiting}</p>
                </>
              ) : null}
            </section>
          )}
          {breaker === null ? null : (
            <section aria-label="Breaker choices">
              <h4 className="fy-round-detail__subheading">The breaker needs a choice</h4>
              <p>
                {breaker.askId === null ? (
                  'The item for your choice is being raised.'
                ) : (
                  <>
                    Choose on the item on your agenda <InboxLink askId={breaker.askId} />.
                  </>
                )}
              </p>
              {breaker.hold === null ? null : <p data-hold="">{commandWords(breaker.hold)}</p>}
              <ul className="fy-round-detail__list">
                {breaker.choices.map(choice => (
                  <li key={choice.choice}>
                    <span>
                      <strong>{choice.label}</strong>
                      <span className="fy-round-detail__quiet">{choice.description}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </section>
      )}
      {watch === null ? null : (
        <section aria-label="Watch" data-section="watch">
          <h3>Watch</h3>
          <dl className="fy-round-detail__facts">
            {watchFacts(watch, now).map(fact => (
              <div key={fact.label}>
                <dt>{fact.label}</dt>
                <dd>{fact.value}</dd>
              </div>
            ))}
          </dl>
          {watch.recent.length === 0 ? null : (
            <ul aria-label="Recent checks" className="fy-round-detail__list">
              {watch.recent.map(check => (
                <li key={`${check.tickAt}:${check.at}`}>
                  <span className="kt-badge" data-tone={check.outcome === 'wake' ? 'warn' : undefined}>
                    {check.outcome}
                  </span>
                  <span>
                    {ageLabel(check.at, now)} ago · {check.reason}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

/** Read again every 15 s: Loops publishes only watch-start, not every store change, so polling is what shows a quiet watch check. */
const DETAIL_EVERY_MS = 15_000;

export const createRoundsPanel = (client: Pick<PluginClient, 'call'>) => {
  const api = endpointsClient(LoopsEndpoints, client);
  return function RoundsPanel({ subject }: PanelProps): ReactNode {
    const now = useNow();
    const detail = useRead(
      async call => (subject === undefined ? undefined : await api.roundDetail({ params: { task: subject }, ...call })),
      [api, subject],
      { every: DETAIL_EVERY_MS },
    );
    if (detail.error !== undefined)
      return (
        <div className="fy-round-detail">
          <p role="alert">The review rounds could not be read.</p>
          <Button onClick={() => void detail.reload()} size="sm" type="button">
            Try again
          </Button>
          <details>
            <summary>Technical details</summary>
            <p>{String(detail.error)}</p>
          </details>
        </div>
      );
    return detail.value === undefined ? null : <RoundDetailSections detail={detail.value} now={now} />;
  };
};
