/**
 * THE LAST WEEKS OF THE PROJECT A TASK IS IN (`dora/:task`): one row a week with how many wishes were finished, how long half of them took at most and
 * how often one came back, and the three that took longest with their pages. The section on a task's page leads here.
 */
import { useOptionalRouter, useRead } from '@ferretry/app';
import { RouteLink } from '@ferretry/app/ui';
import { endpointsClient, type PluginClient, type ScreenProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useMemo, useRef } from 'react';
import { DoraEndpoints, type Week, type Weeks } from '../../contract/index.ts';
import { onThisMachine } from '../lib/address.ts';
import { medianText, weekFacts, weeksShown, weekTitle } from '../lib/week-words.ts';
import { lengthText } from '../lib/words.ts';
import { WeekBars } from './week-bars.tsx';

type Client = Pick<PluginClient, 'call'>;

function WeekRow({ week, back }: { readonly week: Week; readonly back: number }): ReactNode {
  const router = useOptionalRouter();
  return (
    <li>
      <h2 tabIndex={-1}>{weekTitle(week, back)}</h2>
      <p className="fy-weeks__main">
        {week.finished === 0 ? 'Nothing was finished.' : `${String(week.finished)} finished`}
        {week.medianMs === null ? null : <span>{medianText(week.finished, week.medianMs)}</span>}
      </p>
      {weekFacts(week).map(fact => (
        <p className="fy-weeks__fact" key={fact}>
          {fact}
        </p>
      ))}
      {week.slowest.length === 0 ? null : (
        <ul aria-label="These took longest">
          {week.slowest.map(({ id, title, ms }) => (
            <li key={id}>
              <RouteLink onNavigate={to => router?.navigate(to)} to={onThisMachine(`/task/${encodeURIComponent(id)}`)}>
                {title}
              </RouteLink>
              <span>{lengthText(ms)}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function Body({ weeks }: { readonly weeks: Weeks }): ReactNode {
  const shown = weeksShown(weeks.weeks);
  const list = useRef<HTMLOListElement>(null);
  const open = (back: number): void => {
    const row = list.current?.children[back];
    row?.scrollIntoView({ block: 'start' });
    // Where a keyboard and a screen reader read on.
    row?.querySelector('h2')?.focus({ preventScroll: true });
  };
  return (
    <>
      <WeekBars onOpen={open} weeks={shown} />
      <ol className="fy-weeks__list" ref={list}>
        {shown.map((week, back) => (
          <WeekRow back={back} key={week.to} week={week} />
        ))}
      </ol>
      {shown.length === weeks.weeks.length ? null : (
        <p className="fy-weeks__fact">Nothing was finished in the {weeks.weeks.length - shown.length} weeks before.</p>
      )}
      {weeks.notes.map(note => (
        <p className="fy-weeks__fact" key={note}>
          {note}
        </p>
      ))}
    </>
  );
}

export const createWeeksScreen = (client: Client) =>
  function WeeksScreen({ params }: ScreenProps): ReactNode {
    const task = params.task ?? '';
    const router = useOptionalRouter();
    const api = useMemo(() => endpointsClient(DoraEndpoints, client), []);
    const read = useRead(async ({ signal }) => await api.weeks({ params: { taskId: task }, signal }), [api, task]);
    return (
      <div className="fy-weeks">
        <RouteLink onNavigate={to => router?.navigate(to)} to={onThisMachine(`/task/${encodeURIComponent(task)}`)}>
          Back to the task
        </RouteLink>
        <h1>From your words to your yes: the last weeks</h1>
        <p className="fy-weeks__fact">
          The tasks of this project that you asked for and that are done. What ferrets made for themselves is not
          counted. What a task cost is on its own page.
        </p>
        {read.value !== undefined ? (
          <Body weeks={read.value} />
        ) : read.error === undefined ? (
          <p className="fy-weeks__fact">Reading…</p>
        ) : (
          <div role="alert">
            <p className="fy-weeks__fact">The last weeks could not be read.</p>
            <button className="fy-wish__more" onClick={() => void read.reload()} type="button">
              Try again
            </button>
          </div>
        )}
      </div>
    );
  };
