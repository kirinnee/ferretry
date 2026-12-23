/**
 * The `home.ferrets` panel `home-ferrets`: "Ferrets now" on a computer's first page. Four counts, then the ferrets that moved last,
 * each with one line that says what it does. It reads the ferret list the side list reads (`useFerretList`: Device Sync, no
 * request), so the card and the list agree.
 *
 * STANDS STILL. A row is one fixed-height line pair; a line that is replaced is replaced in place (ellipsis, never a wrap), and
 * a row draws again only when its own words change (`memo`), so thirty ferrets moving do not redraw the page.
 */
import { daemonHomeHref, useAppHook } from '@ferretry/app';
import { EmptyFerret, Loading, RouteLink, StaleMark, Button } from '@ferretry/app/ui';
import { HomeCard } from '@ferretry/app';
import { memo, useMemo } from 'react';
import { FERRETS_NEEDS_YOU_HOOK, isFerretsNeedsYou, type ListedFerret } from '../../../contract/index.ts';
import { StatusMark } from '../../lib/status-mark.tsx';
import type { LiveFerretsClient } from '../../lib/client.ts';
import { ferretChatHref } from '../new-ferret/hrefs.ts';
import { type DoingCandidate, useDoingLines } from './use-doing-lines.ts';
import { useListDaemon } from '../list/use-list-daemon.ts';
import { useNeedsYou } from '../list/use-needs-you.ts';
import { useFerretList } from '../list/use-ferret-list.ts';
import { type HomeCounts, homeFerrets, sinceWords, wantsDoingLine } from './home-ferrets-model.ts';
import { useNow } from '@ferretry/app/ui';

const EMPTY_TEXT = 'No ferret has worked here yet. Start one and it shows here: what it does, and when it needs you.';

const COUNTS = [
  ['Working', 'working'],
  ['Need you', 'needYou'],
  ['Idle', 'idle'],
  ['Stopped', 'stopped'],
] as const satisfies readonly (readonly [string, keyof HomeCounts])[];

interface RowProps {
  readonly to: string;
  readonly ferret: ListedFerret;
  readonly title: string;
  readonly line: string;
  readonly when: string;
}

/** One ferret. Memoised by what it says: the ferret object is kept by the list while its values do not change. */
const FerretRow = memo(function FerretRow({ to, ferret, title, line, when }: RowProps) {
  return (
    <li>
      <RouteLink className="fy-hm-ferret" to={to}>
        <StatusMark ferret={ferret} />
        <span>
          <span className="fy-hm-ferret__title">{title}</span>
          <span className="fy-hm-ferret__sub">{line}</span>
        </span>
        <span className="fy-hm-ferret__when">{when}</span>
      </RouteLink>
    </li>
  );
});

export function HomeFerretsCard({ client }: { readonly client: LiveFerretsClient }) {
  const daemon = useListDaemon();
  const provided = useAppHook(daemon, FERRETS_NEEDS_YOU_HOOK);
  const needing = useNeedsYou(isFerretsNeedsYou(provided) ? provided : undefined);
  const wanted = useMemo(() => [...needing.keys()], [needing]);
  const { read, locked, unlock, retry } = useFerretList(client, wanted);
  const now = useNow();
  const ferrets = read.kind === 'ready' ? read.ferrets : undefined;
  // Who needs a "what it does" line: the working ferrets among the rows on screen that have a lead to be read from.
  const first = useMemo(
    () => (ferrets === undefined ? undefined : homeFerrets(ferrets, needing, new Map(), now)),
    [ferrets, needing, now],
  );
  const candidates = useMemo<readonly DoingCandidate[]>(
    () =>
      (first?.rows ?? []).flatMap(row =>
        wantsDoingLine(row.ferret, needing) && row.ferret.parent !== undefined
          ? [{ id: row.ferret.id, parent: row.ferret.parent, signature: `${row.ferret.state}@${row.ferret.stateAt}` }]
          : [],
      ),
    [first, needing],
  );
  const doing = useDoingLines(client, candidates, read.kind === 'ready' && !locked);
  const view = useMemo(
    () => (ferrets === undefined ? undefined : homeFerrets(ferrets, needing, doing, now)),
    [ferrets, needing, doing, now],
  );

  if (daemon === undefined) return null;
  const link = { label: 'All ferrets', to: `${daemonHomeHref(daemon)}/ferrets` };
  if (read.kind === 'loading')
    return (
      <HomeCard link={link} title="Ferrets now">
        {locked ? (
          <p className="fy-hm__note" role="status">
            This computer wants its unlock first. <Button onClick={unlock}>Unlock</Button>
          </p>
        ) : (
          <Loading kind="panel" label="Reading ferrets…" />
        )}
      </HomeCard>
    );
  if (read.kind === 'failed')
    return (
      <HomeCard link={link} title="Ferrets now">
        <p className="fy-hm__note" role="alert">
          {read.sentence} <Button onClick={retry}>Try again</Button>
        </p>
      </HomeCard>
    );
  if (view === undefined) return null;
  if (read.ferrets.length === 0 && !read.more)
    return (
      <HomeCard title="Ferrets now">
        <p className="fy-hm__note" style={{ fontSize: 'var(--hm-row)' }}>
          {EMPTY_TEXT}
        </p>
        <EmptyFerret pose="peek" />
      </HomeCard>
    );
  // The window left stopped ferrets out (or is only a saved part): a count of them is a floor, never a false whole.
  const floor = read.more || read.partial === true;
  return (
    <HomeCard link={link} title="Ferrets now">
      <dl className="fy-hm__counts">
        {COUNTS.map(([label, key]) => {
          const value = view.counts[key];
          const stopped = key === 'stopped';
          return (
            <div
              data-tone={key === 'needYou' && value > 0 ? 'warn' : undefined}
              data-zero={value === 0 ? '' : undefined}
              key={key}
              {...(stopped ? { title: 'Stopped in the last 24 hours' } : {})}
            >
              <dt>{label}</dt>
              <dd>{stopped && floor ? `${String(value)}+` : value}</dd>
            </div>
          );
        })}
      </dl>
      <ul className="fy-hm__rows">
        {view.rows.map(row => (
          <FerretRow
            ferret={row.ferret}
            key={row.ferret.id}
            line={row.line}
            title={row.title}
            to={ferretChatHref(daemon, row.ferret.id)}
            when={sinceWords(row.ferret.stateAt, now)}
          />
        ))}
      </ul>
      {read.heldAt === undefined ? null : <StaleMark now={now} refreshed={false} savedAt={read.heldAt} />}
    </HomeCard>
  );
}
