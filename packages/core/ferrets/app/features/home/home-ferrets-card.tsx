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
import { memo, useEffect, useMemo } from 'react';
import {
  FERRETS_DOING_HOOK,
  FERRETS_NEEDS_YOU_HOOK,
  isFerretsDoing,
  isFerretsNeedsYou,
  type ListedFerret,
} from '../../../contract/index.ts';
import { ferretTitles } from '../../lib/ferret-title.ts';
import { StatusMark } from '../../lib/status-mark.tsx';
import type { LiveFerretsClient } from '../../lib/client.ts';
import { ferretChatHref } from '../new-ferret/hrefs.ts';
import { DOING_OPENING_MAX, type DoingCandidate, useDoingLines } from './use-doing-lines.ts';
import { useListDaemon } from '../list/use-list-daemon.ts';
import { useNeedsYou } from '../list/use-needs-you.ts';
import { useFerretList } from '../list/use-ferret-list.ts';
import { type HomeCounts, homeFerrets, restWords, sinceWords, wantsDoingLine } from './home-ferrets-model.ts';
import { useNow } from '@ferretry/app/ui';

const EMPTY_TEXT = 'No ferret has worked here yet. Start one and it shows here: what it does, and when it needs you.';

const COUNTS = [
  ['Working', 'working'],
  ['Ask you', 'needYou'],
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
  // Without Agenda nobody can say WHICH ferrets wait on a person (its questions are only counted, on the Needs you panel).
  const knowsWho = isFerretsNeedsYou(provided);
  const needing = useNeedsYou(knowsWho ? provided : undefined);
  const doingHook = useAppHook(daemon, FERRETS_DOING_HOOK);
  const provider = isFerretsDoing(doingHook) ? doingHook : undefined;
  const wanted = useMemo(() => [...needing.keys()], [needing]);
  const { read, locked, unlock, retry } = useFerretList(client, wanted);
  const now = useNow();
  const ferrets = read.kind === 'ready' ? read.ferrets : undefined;
  // The list is read once on the page: whoever draws a ferret's name (Agenda's lines) gets it from here, with no read of its own.
  const named = isFerretsNeedsYou(provided) ? provided.named : undefined;
  useEffect(() => {
    if (ferrets === undefined || named === undefined) return;
    named(new Map(ferrets.map(ferret => [ferret.id, ferretTitles(ferret).title])));
  }, [ferrets, named]);
  // Who needs a "what it does" line: the working ferrets among the rows on screen that do not wait on the person.
  const first = useMemo(
    () => (ferrets === undefined ? undefined : homeFerrets(ferrets, needing, new Map(), now)),
    [ferrets, needing, now],
  );
  const candidates = useMemo<readonly DoingCandidate[]>(
    () =>
      (first?.rows ?? [])
        .flatMap(row =>
          wantsDoingLine(row.ferret, needing)
            ? [{ id: row.ferret.id, signature: `${row.ferret.state}@${row.ferret.stateAt}` }]
            : [],
        )
        .slice(0, DOING_OPENING_MAX),
    [first, needing],
  );
  const doing = useDoingLines(client, provider, candidates, read.kind === 'ready' && !locked);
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
  // Without Agenda a parked ferret may have no line of its own in Needs you, so the words that point there are left out.
  const rest = view.rest === undefined ? undefined : { ...view.rest, asking: view.rest.asking && knowsWho };
  return (
    <HomeCard link={link} title="Ferrets now">
      <dl className="fy-hm__counts">
        {COUNTS.map(([label, key]) => {
          const value = view.counts[key];
          const stopped = key === 'stopped';
          // Without Agenda nobody can say WHICH ferrets ask (Needs you says how many questions wait), so that count is left out: a dash
          // beside "2 questions wait for you" reads as a contradiction, and a 0 would be one. A ferret parked on a person is certain.
          if (key === 'needYou' && !knowsWho && value === 0) return null;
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
            // Since when it WORKS is not since when it waits for an answer, so an asking ferret says no time here.
            when={needing.has(row.ferret.id) ? '' : sinceWords(row.ferret.stateAt, now, row.ferret.state)}
          />
        ))}
      </ul>
      {rest === undefined ? null : <p className="fy-hm__note">{restWords(rest, floor)}</p>}
      {read.heldAt === undefined ? null : <StaleMark now={now} refreshed={false} savedAt={read.heldAt} />}
    </HomeCard>
  );
}
