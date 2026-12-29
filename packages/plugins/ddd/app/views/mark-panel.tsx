/**
 * THE SMALL SECTION OF A TASK'S, A TOPIC'S AND AN ITEM'S PAGE that says which bounded context the thing stands in: the word as a pill, then
 * the plain lines the daemon wrote (what the context is, what belongs to it, what it may use, each crossing). It reads `GET /v1/ddd/marks/:id`
 * once when it is shown, and again when the slot's `stamp` or `subject` changes and when the page comes back into view; nothing is polled.
 *
 * It draws NOTHING (no box, no words, no loading line) while it waits, and when nothing stands there, when the thing is not found, when this
 * is an older computer and when the read fails: a page with no context is the ordinary page. There is no button: a person says a change in
 * words to the ferret.
 */
import { useRead } from '@ferretry/app';
import { endpointsClient, type PanelProps, type PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect } from 'react';
import { DddEndpoints, type MarkAnswer } from '../../contract/index.ts';
import './mark-panel.css';

/** How the daemon begins the line of a crossing (`pageLines` in `daemon/lib/words.ts`); only read for an answer that says `crosses`. */
export const CROSSING_LINE = 'Crosses into ';

const stampOf = (props: unknown): string => {
  const stamp = (props as { readonly stamp?: unknown } | null)?.stamp;
  return typeof stamp === 'string' ? stamp : '';
};

/** The section for one answer; nothing for an answer with no lines. */
export function MarkView({ answer }: { readonly answer: MarkAnswer }): ReactNode {
  if (answer.lines.length === 0) return null;
  return (
    <section aria-label="Bounded context" className="fy-ddd" data-ddd="">
      <p className="fy-ddd__head">
        <span className="fy-ddd__label">Bounded context</span>
        {answer.tag === undefined ? null : (
          <span aria-label={answer.tag.means} className="kt-badge" role="img" title={answer.tag.means}>
            <span aria-hidden="true" className="kt-badge__text">
              {answer.tag.text}
            </span>
          </span>
        )}
      </p>
      <ul className="fy-ddd__lines">
        {answer.lines.map((line, index) => (
          // A line is plain text and the list never reorders, so its place is its key.
          // biome-ignore lint/suspicious/noArrayIndexKey: two lines may read alike
          <li data-crossing={answer.crosses && line.startsWith(CROSSING_LINE) ? '' : undefined} key={index}>
            {line}
          </li>
        ))}
      </ul>
    </section>
  );
}

export const createMarkPanel = (client: Pick<PluginClient, 'call'>) => {
  const api = endpointsClient(DddEndpoints, client);
  return function MarkPanel(props: PanelProps): ReactNode {
    const { subject } = props;
    const stamp = stampOf(props);
    // A failure of any kind is "nothing stands here": the read answers `null`, so an older answer is never kept under it either.
    const mark = useRead<MarkAnswer | null>(
      async call => {
        if (subject === undefined) return null;
        try {
          return await api.mark({ params: { id: subject }, ...call });
        } catch {
          return null;
        }
      },
      [api, subject, stamp],
    );
    const { refresh } = mark;
    useEffect(() => {
      const back = (): void => {
        if (document.visibilityState === 'visible') void refresh();
      };
      document.addEventListener('visibilitychange', back);
      return () => document.removeEventListener('visibilitychange', back);
    }, [refresh]);
    return mark.value === undefined || mark.value === null ? null : <MarkView answer={mark.value} />;
  };
};
