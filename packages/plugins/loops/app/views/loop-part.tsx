/**
 * THE PART "LOOP" OF A TASK (panel `loop` on `card.detail`): the rounds of the rebuild loop as groups, a table of every ferret in
 * them (role, model, minutes, tokens, money, fullest context) with totals, a bar for each ferret on one shared time line, and the
 * small notes. It draws nothing for a task with no rebuild run. A ferret's name opens that ferret, where its time is.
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

export function LoopPart({ read, now }: { readonly read: LoopRead; readonly now: number }): ReactNode {
  const router = useOptionalRouter();
  if (read.run === null || read.rounds.length === 0) return null;
  const model = loopPartModel(read, now);
  return (
    <section aria-label="Loop" className="fy-loop-part" data-section="loop">
      <h3>Loop</h3>
      <p className="fy-loop-part__sum" data-loop-totals="">
        <span>{model.totals.minutes}</span>
        <span>{model.totals.tokens}</span>
        <span>{model.totals.money}</span>
        <span>fullest context {model.totals.context}</span>
      </p>
      {model.groups.map(group => (
        <section aria-label={group.title} className="fy-loop-part__round" data-round={group.n} key={group.n}>
          <h4>
            {group.title} <span className="kt-badge">{group.state}</span>
          </h4>
          <div className="fy-loop-part__scroll">
            <table className="fy-loop-part__table">
              <thead>
                <tr>
                  <th>Role</th>
                  <th>Model</th>
                  <th className="r">Minutes</th>
                  <th className="r">Tokens</th>
                  <th className="r">Money</th>
                  <th className="r">Fullest context</th>
                </tr>
              </thead>
              <tbody>
                {group.rows.map(row => (
                  <tr data-ferret={row.ferret} key={row.key}>
                    <td>
                      <RouteLink
                        onNavigate={to => router?.navigate(to)}
                        to={inMachine(`/ferrets/${encodeURIComponent(row.ferret)}/chat`)}
                      >
                        {row.role}
                      </RouteLink>
                      {row.waiting === null ? null : <span className="fy-loop-part__quiet">waits for {row.waiting}</span>}
                    </td>
                    <td data-label="Model">{row.model}</td>
                    <td className="r" data-label="Minutes">
                      {row.minutes}
                    </td>
                    <td className="r" data-label="Tokens">
                      {row.tokens}
                    </td>
                    <td className="r" data-label="Money">
                      {row.money}
                    </td>
                    <td className="r" data-label="Fullest context">
                      {row.context}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
        </section>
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
