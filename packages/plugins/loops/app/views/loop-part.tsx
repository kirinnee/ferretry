/**
 * THE PART "LOOP" OF A TASK (panel `loop` on `card.detail`): one line on top (which round, who works or waits), the totals with
 * their names, then the rounds, newest first and open, older ones closed. A round lists every ferret (now, role, minutes, money; model,
 * tokens, fullest context) and draws a bar for each on one shared time line, then its decisions; the small notes close the part. It draws nothing for a task with no rebuild run. A ferret's name opens that ferret, where its time is.
 */
import { useOptionalRouter, useRead } from '@ferretry/app';
import { RouteLink, useNow } from '@ferretry/app/ui';
import { endpointsClient, type PanelProps, type PluginClient } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { type LoopRead, LoopsEndpoints } from '../../contract/index.ts';
import { loopPartModel } from '../lib/loop-part.ts';
import { inMachine } from './round-detail.tsx';
import './loop-part.css';

/** Read again every 15 s: a seat starting or ending is not published as an event. */
const LOOP_EVERY_MS = 15_000;

/** The columns of a row, in the order a wide screen reads them. The same widths hold in every round (see the css). */
const HEAD = [
  ['Now', 'st'],
  ['Role', 'role'],
  ['Model', 'model'],
  ['Minutes', 'min r'],
  ['Tokens', 'tok r'],
  ['Money', 'money r'],
  ['Fullest context', 'ctx r'],
] as const;

export function LoopPart({ read, now }: { readonly read: LoopRead; readonly now: number }): ReactNode {
  const router = useOptionalRouter();
  if (read.run === null || read.rounds.length === 0) return null;
  const model = loopPartModel(read, now);
  const { totals } = model;
  return (
    <section aria-label="Loop" className="fy-loop-part" data-section="loop">
      <h3>Loop</h3>
      <p className="fy-loop-part__headline" data-loop-headline="">
        {model.headline}
      </p>
      <dl className="fy-loop-part__sum" data-loop-totals="">
        <div>
          <dt>Time</dt>
          <dd>{totals.time}</dd>
        </div>
        <div>
          <dt>Tokens</dt>
          <dd>{totals.tokens}</dd>
        </div>
        <div>
          <dt>Money</dt>
          <dd>{totals.money}</dd>
        </div>
        <div>
          <dt>Fullest context</dt>
          <dd>{totals.context}</dd>
        </div>
      </dl>
      {totals.why === null ? null : (
        <p className="fy-loop-part__why" data-loop-why="">
          {totals.why}
        </p>
      )}
      {model.groups.map(group => (
        <details className="fy-loop-part__round" data-round={group.n} key={group.n} open={group.open}>
          <summary>
            <h4>
              {group.title} <span className="kt-badge">{group.state}</span>
            </h4>
          </summary>
          <ul aria-label={`${group.title} ferrets`} className="fy-loop-part__rows">
            <li aria-hidden="true" className="fy-loop-part__row fy-loop-part__head">
              {HEAD.map(([name, cell]) => (
                <span
                  className={cell
                    .split(' ')
                    .map(part => (part === 'r' ? 'r' : `fy-loop-part__${part}`))
                    .join(' ')}
                  key={name}
                >
                  {name}
                </span>
              ))}
            </li>
            {group.rows.map(row => (
              <li className="fy-loop-part__row" data-ferret={row.ferret} data-status={row.status} key={row.key}>
                <span className="fy-loop-part__st" data-cell="">
                  {row.status}
                </span>
                <span className="fy-loop-part__role" data-cell="">
                  <RouteLink
                    onNavigate={to => router?.navigate(to)}
                    to={inMachine(`/ferrets/${encodeURIComponent(row.ferret)}/chat`)}
                  >
                    {row.role}
                  </RouteLink>
                  {row.waiting === null ? null : <span className="fy-loop-part__quiet">waits for {row.waiting}</span>}
                </span>
                <span className="fy-loop-part__min r" data-cell="">
                  {row.minutes}
                </span>
                <span className="fy-loop-part__money r" data-cell="">
                  {row.money}
                </span>
                <span className="fy-loop-part__detail">
                  <span className="fy-loop-part__model" data-cell="">
                    {row.model}
                  </span>
                  <span className="fy-loop-part__tok r" data-cell="">
                    {row.tokens}
                  </span>
                  <span className="fy-loop-part__ctx r" data-cell="">
                    {row.context}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          <ul aria-label={`${group.title} on one time line`} className="fy-loop-part__bars">
            {group.rows.map(row => (
              <li key={row.key}>
                <span className="fy-loop-part__bar-name">{row.role}</span>
                <span className="fy-loop-part__track">
                  <i
                    data-waiting={row.waiting === null ? undefined : ''}
                    style={{ left: `${String(row.left)}%`, width: `${String(row.width)}%` }}
                  />
                </span>
                <span className="fy-loop-part__bar-min">{row.minutes}</span>
              </li>
            ))}
          </ul>
          {group.decided.length === 0 ? null : (
            <ul aria-label={`${group.title} decided`} className="fy-loop-part__decided">
              {group.decided.map(line => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
        </details>
      ))}
      {model.notes.length === 0 ? null : (
        <section aria-label="Small notes">
          <h4>Small notes</h4>
          <ul className="fy-loop-part__decided">
            {model.notes.map(note => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}

export const createLoopPanel = (client: Pick<PluginClient, 'call'>) => {
  const api = endpointsClient(LoopsEndpoints, client);
  return function LoopPanel({ subject }: PanelProps): ReactNode {
    const now = useNow();
    const read = useRead(
      async call => (subject === undefined ? undefined : await api.roundLoop({ params: { task: subject }, ...call })),
      [api, subject],
      { every: LOOP_EVERY_MS },
    );
    if (read.error !== undefined) return <p role="alert">The loop could not be read: {String(read.error)}</p>;
    return read.value === undefined ? null : <LoopPart read={read.value} now={now} />;
  };
};
