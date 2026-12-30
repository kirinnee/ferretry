/**
 * "FROM YOUR WORDS TO YOUR YES", a section of a task's page (`card.detail`): how long the wish took, where the time went, what it cost and
 * who worked on it. One `Fold`, closed until it is opened. The answer reads the ferrets' transcripts, so it is
 * asked for while the section is open and never before; closed again, the line keeps the length and the cost that were read. The daemon
 * works it out (`contract/wish.ts`); this only draws it. Where a limit cut the read short the next read goes on.
 */
import { useOptionalRouter, useRead, viewerMoment } from '@ferretry/app';
import { Fold, FoldPage, RouteLink } from '@ferretry/app/ui';
import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { DoraEndpoints, type Wish, type WishFerret, type WishPart } from '../../contract/index.ts';
import { onThisMachine } from '../lib/address.ts';
import { type ReadOn, readOn } from '../lib/read-on.ts';
import {
  backLine,
  closedLine,
  costText,
  lengthText,
  moneyText,
  PART_LOOKS,
  shareText,
  spanLine,
  tokensText,
} from '../lib/words.ts';

type Client = Pick<PluginClient, 'call'>;

/** This many of the parts and of the ferrets are drawn at first; the rest stand behind their button. */
const FEW = 5;

const Swatch = ({ part }: { readonly part: WishPart }): ReactNode => (
  <span
    aria-hidden="true"
    className="fy-wish__sw"
    data-look={PART_LOOKS[part].look}
    style={{ ['--c' as string]: PART_LOOKS[part].tone }}
  />
);

function Strip({ wish }: { readonly wish: Wish }): ReactNode {
  if (wish.wallMs === 0) return null;
  return (
    <div
      aria-label="The whole time from start to end, coloured by what it went on. The list below has the same figures."
      className="fy-wish__strip"
      role="img"
    >
      {wish.strip.map(({ part, from, to }) => (
        <span
          data-look={PART_LOOKS[part].look}
          key={from}
          style={{ flexGrow: to - from, ['--c' as string]: PART_LOOKS[part].tone }}
        />
      ))}
    </div>
  );
}

function Parts({ wish }: { readonly wish: Wish }): ReactNode {
  const [all, setAll] = useState(false);
  const shown = all ? wish.parts : wish.parts.slice(0, FEW);
  return (
    <section aria-label="Where the time went">
      <h4>Where the time went</h4>
      <ul className="fy-wish__rows">
        {shown.map(({ part, ms, spend }) => (
          <li key={part}>
            <Swatch part={part} />
            <span>
              {PART_LOOKS[part].word}
              {spend === null ? null : <small>{costText(spend)}</small>}
            </span>
            <span className="fy-wish__n">
              {lengthText(ms)}
              <small>{shareText(ms, wish.wallMs)}</small>
            </span>
          </li>
        ))}
      </ul>
      {shown.length === wish.parts.length ? null : (
        <button className="fy-wish__more" onClick={() => setAll(true)} type="button">
          Show all {wish.parts.length}
        </button>
      )}
    </section>
  );
}

function Cost({ wish }: { readonly wish: Wish }): ReactNode {
  const { spend, notPlaced } = wish;
  if (spend === null && notPlaced === null) return null;
  return (
    <section aria-label="What it cost">
      <h4>What it cost</h4>
      <p className="fy-wish__money">{moneyText(spend)}</p>
      {spend === null ? null : (
        <p className="fy-wish__cap">
          {tokensText(spend.inputTokens)} tokens read new, {tokensText(spend.cachedInputTokens)} read again from the
          cache, {tokensText(spend.outputTokens)} written.
        </p>
      )}
      {spend?.why === undefined ? null : <p className="fy-wish__cap">{spend.why}</p>}
      {notPlaced === null ? null : (
        <p className="fy-wish__cap">Not in it: {moneyText(notPlaced)} that belongs to several tasks at once.</p>
      )}
    </section>
  );
}

function FerretRow({ ferret }: { readonly ferret: WishFerret }): ReactNode {
  const router = useOptionalRouter();
  const known = ferret.status === 'unreadable' ? 'time not known' : `${lengthText(ferret.workedMs)} at work`;
  return (
    <li>
      <span>
        {ferret.name === null ? (
          'A ferret that is gone'
        ) : (
          <RouteLink
            onNavigate={to => router?.navigate(to)}
            to={onThisMachine(`/ferrets/${encodeURIComponent(ferret.id)}/chat`)}
          >
            {ferret.name}
          </RouteLink>
        )}
        <small>
          {ferret.role === 'reviewed' ? 'Reviewer, ' : ''}
          {known}
        </small>
      </span>
      <span className="fy-wish__n">{costText(ferret.spend)}</span>
    </li>
  );
}

function Ferrets({ wish }: { readonly wish: Wish }): ReactNode {
  const [all, setAll] = useState(false);
  const { ferrets } = wish;
  if (ferrets.length === 0) return null;
  const shown = all ? ferrets : ferrets.slice(0, FEW);
  return (
    <section aria-label="Who worked on it">
      <h4>Who worked on it</h4>
      <ul className="fy-wish__ferrets">
        {shown.map(ferret => (
          <FerretRow ferret={ferret} key={ferret.id} />
        ))}
      </ul>
      {shown.length === ferrets.length ? null : (
        <button className="fy-wish__more" onClick={() => setAll(true)} type="button">
          Show all {ferrets.length} ferrets
        </button>
      )}
    </section>
  );
}

function Body({ wish }: { readonly wish: Wish }): ReactNode {
  const router = useOptionalRouter();
  const back = backLine(wish);
  return (
    <>
      <p className="fy-wish__length">{lengthText(wish.wallMs)}</p>
      <p className="fy-wish__cap">{spanLine(wish, viewerMoment)}</p>
      {back === '' ? null : <p className="fy-wish__cap">{back}</p>}
      <Strip wish={wish} />
      {wish.status === 'partial' ? (
        <p className="fy-wish__cap" role="status">
          Still reading. The figures below grow.
        </p>
      ) : null}
      <Parts wish={wish} />
      <Cost wish={wish} />
      <Ferrets wish={wish} />
      {wish.notes.length === 0 ? null : (
        <section aria-label="What is not in these figures">
          <h4>Good to know</h4>
          <ul className="fy-wish__notes">
            {wish.notes.map(note => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </section>
      )}
      <RouteLink onNavigate={to => router?.navigate(to)} to={onThisMachine(`/dora/${encodeURIComponent(wish.task)}`)}>
        The last weeks of this project
      </RouteLink>
    </>
  );
}

type Api = ReturnType<typeof endpointsClient<typeof DoraEndpoints>>;

/** Mounted only while the section is open, so the whole answer is read only then. */
function Opened({
  api,
  task,
  onRead,
}: {
  readonly api: Api;
  readonly task: string;
  readonly onRead: (wish: Wish) => void;
}): ReactNode {
  const last = useRef<ReadOn>(undefined);
  const read = useRead(async ({ signal }) => await api.wish({ params: { taskId: task }, signal }), [api, task], {
    every: wish => {
      last.current = wish === undefined ? undefined : readOn(last.current, wish);
      return last.current?.waitMs;
    },
  });
  const wish = read.value;
  useEffect(() => {
    if (wish !== undefined) onRead(wish);
  }, [wish, onRead]);
  if (wish !== undefined) return <Body wish={wish} />;
  if (read.error === undefined) return <p className="fy-wish__cap">Reading…</p>;
  return (
    <div role="alert">
      <p className="fy-wish__cap">The time of this task could not be read.</p>
      <button className="fy-wish__more" onClick={() => void read.reload()} type="button">
        Try again
      </button>
    </div>
  );
}

function WishSection({ client, task }: { readonly client: Client; readonly task: string }): ReactNode {
  const api = useMemo(() => endpointsClient(DoraEndpoints, client), [client]);
  const [seen, setSeen] = useState<Wish>();
  return (
    <FoldPage page="task-detail">
      <Fold
        className="fy-wish"
        id="wish-time"
        level={3}
        summary={seen === undefined ? undefined : closedLine(seen)}
        title="From your words to your yes"
      >
        <Opened api={api} onRead={setSeen} task={task} />
      </Fold>
    </FoldPage>
  );
}

export const createWishPanel = (client: Client) =>
  function WishPanel({ subject }: { readonly subject?: string | undefined }): ReactNode {
    return subject === undefined ? null : <WishSection client={client} key={subject} task={subject} />;
  };
