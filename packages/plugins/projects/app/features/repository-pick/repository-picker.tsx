/**
 * REPOSITORY PICKER: choose repositories from a list instead of pasting links. One piece, placed by whoever owns the page (the empty
 * project's question, the project's repositories under More, the setup's "Which repositories?"): account on top, search, the rows, one
 * button that counts, and the quiet links. It owns no tab and no page.
 *
 * - The accounts are the connected ones (`useGitAccounts`); none = the place of the list holds "Connect GitHub" (Git accounts' own card),
 *   and when it connects, the list stands there by itself. The account is a small menu; "Connect another account" is in it.
 * - The list is the daemon's (`repositories-api.ts`), newest push first. The NEWEST question wins: a late answer of another account
 *   (or of an earlier read) is thrown away. A read that fails wholly arrives as an ERROR and is said in the place of the rows with its
 *   plain sentence (401 signed out, 429 the limit and when it opens, else the sentence it carries) and Try again, NEVER as an empty list.
 * - A search filters what is HERE at once; one word is then asked of GitHub only when the list is not whole, and its hits are added
 *   after. A search that fails says so in the foot.
 * - The ticks are GitHub ids with the account each came from (ids only, in this tab's session memory), so they stay over a search,
 *   another account and a reload, and the button and the foot count the same number.
 *   NOTHING stands between the search and the first row: room for a first "Choose all" row later, not built.
 * - Before the press, one grey text says where each copy will lie (the daemon's word, passed in) and the key (naming every account ticked).
 * - The press hands the ticked repositories (with their account) to `onAdd`; the copy and its rows are `RepositoryCopies`.
 */
import { Button, ContextMenu, type ContextMenuItem } from '@ferretry/app/ui';
import { Check, ChevronDown, Lock, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectsConnectAccount } from '../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import type { GitAccountRow } from '../create-project/accounts-api.ts';
import { ConnectCard } from '../create-project/connect-card.tsx';
import type { GitAccountsState } from '../create-project/use-git-accounts.ts';
import {
  alreadyThere,
  beforePress,
  buttonLabel,
  failureWords,
  footLine,
  matching,
  type PickContext,
  type Placement,
  problemWords,
  searchPlan,
  sincePushShort,
  smallWord,
} from './pick-model.ts';
import { askPlacement, type Placed, type PlacementTarget } from './placement-api.ts';
import {
  type PickableRepository,
  readRepositories,
  refreshRepositories,
  type RepositoryList,
  searchRepositories,
} from './repositories-api.ts';

/** One account's ticks with the placement the person was shown for them. */
export interface PressGroup {
  readonly accountId: string;
  readonly ids: readonly number[];
  readonly alsoTicked: number;
  readonly placement: Placed;
}

export interface PickedRepository {
  readonly account: GitAccountRow;
  readonly repository: PickableRepository;
}

export interface RepositoryPickerProps {
  readonly client: ProjectsClient;
  readonly accounts: GitAccountsState;
  readonly connectAccount: ProjectsConnectAccount | undefined;
  /** "Add 3 repositories" in a project, "Make 2 projects" in the setup. */
  readonly where: 'project' | 'setup';
  /** Where a copy will lie, until the daemon's answer to `ask` is there (or when `ask` is absent). */
  readonly placement: Placement;
  /**
   * The ONE question before the press: the daemon says where each tick will lie, the words for all rows (folder taken, on this computer,
   * in this project), the key and the account a later repository would use. Absent = `placement` and `context` stand as given.
   */
  readonly ask?: PlacementTarget;
  /** The project already holds a key for the picked account: the key sentence goes. */
  readonly keyThere?: boolean;
  /** What the project holds already (ids linked, folder names taken). */
  readonly context: PickContext;
  /** Names the tick memory of this place (ids only, in the tab's session memory); absent = nothing is kept over a reload. */
  readonly memoryKey?: string;
  /** The press. */
  /**
   * The press. `groups` (when the daemon was asked) holds, for each account that has ticks, the ids, how many more are ticked at other
   * accounts and THE PLACEMENT THAT WAS DRAWN: the copy sends exactly that one, never an answer asked after the press.
   */
  readonly onAdd: (picked: readonly PickedRepository[], groups?: readonly PressGroup[]) => void;
  /** A press is going on: the button is busy. */
  readonly busy?: boolean;
  /** "Paste a link": the caller opens the link field in place. Absent = the link is not offered. */
  readonly onPasteLink?: () => void;
  readonly now?: () => number;
  /** Tests' clock for the pause before a search is sent: resolves when the delay has passed. Absent, a real timer waits. */
  readonly wait?: (ms: number) => Promise<void>;
}

/** How long the person stops typing before one word is sent to GitHub. */
const SEARCH_PAUSE_MS = 300;
/** Rows drawn at first and each time the end of the list comes near: a long list draws only what is seen (1,000 rows made one tick take a second on a slowed phone). */
const DRAW_STEP = 60;
/** A finger needs 44 px. */
const TEXT_BUTTON = 'm-0 inline-flex min-h-[44px] items-center border-0 bg-transparent p-0 text-accent underline';

const TEXT_BUTTON_PLAIN = 'm-0 inline-flex min-h-[44px] items-center border-0 bg-transparent p-0 text-ui text-accent';

/** Ticked ids, each with the account it came from. */
type Ticks = ReadonlyMap<number, string>;

type Read =
  | { readonly phase: 'reading' }
  | { readonly phase: 'ready'; readonly list: RepositoryList; readonly refreshing: boolean }
  | { readonly phase: 'failed'; readonly cause: unknown };

const readMemory = (key: string | undefined): Ticks => {
  const none = new Map<number, string>();
  if (key === undefined) return none;
  try {
    const raw = window.sessionStorage.getItem(`fy.repopick.${key}`);
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    if (!Array.isArray(parsed)) return none;
    for (const entry of parsed)
      if (Array.isArray(entry) && Number.isInteger(entry[0]) && typeof entry[1] === 'string')
        none.set(entry[0] as number, entry[1]);
    return none;
  } catch {
    return none;
  }
};

const writeMemory = (key: string | undefined, ticks: Ticks): void => {
  if (key === undefined) return;
  try {
    window.sessionStorage.setItem(`fy.repopick.${key}`, JSON.stringify([...ticks]));
  } catch {
    // A tab that cannot keep it keeps the ticks for as long as the page lives.
  }
};

/** The account on top of the card: a round letter, the name and an arrow; the app's own menu holds the others and "Connect another account". */
function AccountMenu({
  rows,
  current,
  onPick,
  onConnectAnother,
}: {
  readonly rows: readonly GitAccountRow[];
  readonly current: GitAccountRow;
  readonly onPick: (id: string) => void;
  readonly onConnectAnother: () => void;
}) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const items: readonly ContextMenuItem[] = [
    ...rows
      .filter(row => row.id !== current.id)
      .map(row => ({ key: row.id, label: `@${row.login}`, onSelect: () => onPick(row.id) })),
    {
      key: 'connect-another',
      label: 'Connect another account',
      onSelect: onConnectAnother,
      separatorBefore: rows.length > 1,
    },
  ];
  return (
    <div data-repo-account-menu="">
      <button
        ref={trigger}
        type="button"
        className="flex min-h-[44px] w-full items-center gap-2 border-0 bg-transparent px-3 text-start text-fg"
        aria-haspopup="menu"
        aria-expanded={at !== null}
        onClick={() => {
          const box = trigger.current?.getBoundingClientRect();
          setAt(at === null ? { x: box?.left ?? 0, y: (box?.bottom ?? 0) + 4 } : null);
        }}
        data-repo-account=""
      >
        <span
          className="inline-flex size-6 items-center justify-center rounded-full bg-accent text-meta font-semibold text-on-accent"
          aria-hidden="true"
        >
          {current.login.slice(0, 1).toUpperCase()}
        </span>
        <span className="flex-1 font-medium">@{current.login}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <ContextMenu
        anchor={at ?? { x: 0, y: 0 }}
        ariaLabel="GitHub account"
        items={items}
        onClose={() => setAt(null)}
        open={at !== null}
        triggerRef={trigger}
      />
    </div>
  );
}

/** One row, ONE line: tick, name bold, owner grey, then (right edge) the lock when private and the short time. A special word goes under the name. */
function RepositoryRow({
  row,
  word,
  ticked,
  now,
  onToggle,
}: {
  readonly row: PickableRepository;
  readonly word: string | undefined;
  readonly ticked: boolean;
  readonly now: number;
  readonly onToggle: () => void;
}) {
  const locked = alreadyThere(word);
  return (
    <label
      className="flex min-h-[44px] items-center gap-3 border-0 px-3 py-1 aria-disabled:opacity-60 md:min-h-9 md:py-0"
      data-choice={String(row.id)}
      data-selected={ticked}
      aria-disabled={locked || undefined}
      style={{ cursor: locked ? 'default' : 'pointer' }}
    >
      <input
        type="checkbox"
        className="sr-only"
        checked={ticked}
        disabled={locked}
        onChange={onToggle}
        aria-label={row.name}
      />
      {/* A row that is in the project already has no tick box; its place stays empty so every name stands in one column. */}
      <span
        className={`inline-flex size-5 shrink-0 items-center justify-center rounded ${locked ? '' : 'border border-border-soft data-[on=true]:border-accent data-[on=true]:bg-accent data-[on=true]:text-on-accent'}`}
        data-on={ticked}
        aria-hidden="true"
      >
        {ticked && !locked ? <Check size={14} /> : null}
      </span>
      {/* Name, owner and the small word are ONE line that wraps, 8 px apart: with no room the owner and the word go to the next line, and a name longer than the width breaks at any letter. */}
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
        <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{row.name}</span>
        <span className="text-meta text-muted">{row.owner}</span>
        {word === undefined ? null : <span className="text-meta text-muted">{word}</span>}
      </span>
      {row.private ? <Lock size={14} className="shrink-0 text-muted" aria-label="private" /> : null}
      <span className="w-10 shrink-0 text-end text-meta text-muted">{sincePushShort(row.pushedAt, now)}</span>
    </label>
  );
}

export function RepositoryPicker({
  client,
  accounts,
  connectAccount,
  where,
  placement,
  ask,
  keyThere = false,
  context,
  memoryKey,
  onAdd,
  busy = false,
  onPasteLink,
  now = Date.now,
  wait,
}: RepositoryPickerProps) {
  const rows = accounts.accounts ?? [];
  const [accountId, setAccountId] = useState<string | null>(null);
  const account = rows.find(row => row.id === accountId) ?? rows[0];
  const [read, setRead] = useState<Read>({ phase: 'reading' });
  const [text, setText] = useState('');
  const [hits, setHits] = useState<RepositoryList | undefined>(undefined);
  const [drawn, setDrawn] = useState(DRAW_STEP);
  const [endMark, setEndMark] = useState<HTMLElement | null>(null);
  // The end of what is drawn comes into view: draw the next rows (no observer, e.g. a test window: all rows are drawn).
  useEffect(() => {
    if (endMark === null || typeof IntersectionObserver === 'undefined') return undefined;
    const watch = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) setDrawn(count => count + DRAW_STEP);
      },
      { root: endMark.parentElement, rootMargin: '200px' },
    );
    watch.observe(endMark);
    return () => watch.disconnect();
  }, [endMark]);
  const [searchFailed, setSearchFailed] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [ticks, setTicks] = useState<Ticks>(() => readMemory(memoryKey));
  const [gone, setGone] = useState(0);
  const [pressing, setPressing] = useState(false);
  // The placement drawn for each account that has ticks (and the current one), with the question it answers.
  const [shown, setShown] = useState<Record<string, { readonly for: string; readonly answer: Placed }>>({});
  const [placementFailed, setPlacementFailed] = useState(false);
  const placementTurn = useRef(0);
  // Every repository seen, by id, with the account it came from: the ticks outlive the list on screen.
  const seen = useRef(new Map<number, PickedRepository>());
  // The newest question wins: a late answer of an older read (another account, an earlier Refresh) is thrown away.
  const newest = useRef(0);

  const take = useCallback((list: RepositoryList, owner: GitAccountRow): void => {
    for (const repository of list.repositories) seen.current.set(repository.id, { account: owner, repository });
  }, []);

  const load = useCallback(
    (how: 'read' | 'refresh', owner: GitAccountRow, keepRows = false): void => {
      newest.current += 1;
      const mine = newest.current;
      setHits(undefined);
      setSearchFailed(false);
      setRead(previous =>
        keepRows && previous.phase === 'ready' ? { ...previous, refreshing: true } : { phase: 'reading' },
      );
      const call = how === 'read' ? readRepositories : refreshRepositories;
      void call(client, owner.id).then(
        list => {
          if (mine !== newest.current) return;
          take(list, owner);
          setRead({ phase: 'ready', list, refreshing: false });
        },
        (cause: unknown) => {
          if (mine === newest.current) setRead({ phase: 'failed', cause });
        },
      );
    },
    [client, take],
  );

  const accountKey = account?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of the picked account reads its list; the row itself is read inside.
  useEffect(() => {
    if (account !== undefined) load('read', account);
  }, [accountKey, load]);

  useEffect(() => writeMemory(memoryKey, ticks), [memoryKey, ticks]);

  // The ONE question before the press, for EACH account that has ticks (and the current one): asked again, after a short pause, when
  // the ticks change. What is sent at the press is what was drawn here.
  const askKey = ask === undefined ? undefined : JSON.stringify(ask);
  const questions = useMemo(() => {
    const owners = new Set<string>([...ticks.values()]);
    if (account !== undefined) owners.add(account.id);
    return [...owners].sort().map(owner => {
      const ids = [...ticks]
        .filter(([, who]) => who === owner)
        .map(([id]) => id)
        .sort((x, y) => x - y);
      const also = ticks.size - ids.length;
      return { owner, ids, also, key: `${owner}:${askKey}:${ids.join(',')}:${also}` };
    });
  }, [ticks, account, askKey]);
  const questionKey = questions.map(one => one.key).join('|');
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key names everything the questions depend on.
  useEffect(() => {
    if (ask === undefined || questions.length === 0) return undefined;
    placementTurn.current += 1;
    const mine = placementTurn.current;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = (): void => {
      if (!live) return;
      void Promise.allSettled(questions.map(one => askPlacement(client, one.owner, ask, one.ids, one.also))).then(
        results => {
          if (!live || mine !== placementTurn.current) return;
          const next: Record<string, { readonly for: string; readonly answer: Placed }> = {};
          let failed = false;
          results.forEach((result, index) => {
            const one = questions[index];
            if (one === undefined) return;
            if (result.status === 'fulfilled') next[one.owner] = { for: one.key, answer: result.value };
            else failed = true;
          });
          setShown(next);
          setPlacementFailed(failed);
        },
      );
    };
    const pause = ticks.size === 0 ? 0 : SEARCH_PAUSE_MS;
    if (wait === undefined) timer = setTimeout(run, pause);
    else void wait(pause).then(run);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [questionKey, client, wait]);

  const list = read.phase === 'ready' ? read.list : undefined;
  const plan = useMemo(() => searchPlan(text), [text]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new search or account draws from the top again.
  useEffect(() => setDrawn(DRAW_STEP), [text, account?.id]);
  // GitHub is asked one word only when the list here is not whole; what is here is filtered at once, whatever GitHub says.
  const askGithub = plan.kind === 'word' && list !== undefined && !list.complete;
  const planWord = plan.kind === 'word' ? plan.word : undefined;
  useEffect(() => {
    setSearchFailed(false);
    if (!askGithub || account === undefined || planWord === undefined) {
      setHits(undefined);
      return undefined;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = (): void => {
      if (!live) return;
      void searchRepositories(client, account.id, planWord).then(
        found => {
          if (!live) return;
          take(found, account);
          setHits(found);
        },
        () => {
          if (!live) return;
          setHits(undefined);
          setSearchFailed(true);
        },
      );
    };
    if (wait === undefined) timer = setTimeout(ask, SEARCH_PAUSE_MS);
    else void wait(SEARCH_PAUSE_MS).then(ask);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [askGithub, planWord, account, client, take, wait]);

  const answerNow = account === undefined ? undefined : shown[account.id]?.answer;
  const effectiveContext: PickContext =
    answerNow === undefined
      ? context
      : {
          here: new Set([...context.here, ...answerNow.facts.inProject]),
          onComputer: new Set(
            [...seen.current.values()]
              .filter(one =>
                answerNow.facts.onComputer.some(
                  found => found.owner === one.repository.owner && found.name === one.repository.name,
                ),
              )
              .map(one => one.repository.id),
          ),
          takenFolders: new Set([...context.takenFolders, ...answerNow.facts.taken]),
        };
  // A tick the facts name as in the project or on this computer never counts (not in the button, the question or the press).
  const staleTicks = [...ticks.keys()]
    .filter(id => effectiveContext.here.has(id) || effectiveContext.onComputer?.has(id) === true)
    .join(',');
  useEffect(() => {
    if (staleTicks === '') return;
    const stale = new Set(staleTicks.split(',').map(Number));
    setTicks(current => new Map([...current].filter(([id]) => !stale.has(id))));
  }, [staleTicks]);

  if (accounts.accounts !== null && rows.length === 0)
    return (
      <div className="grid gap-md" data-repo-picker="no-account">
        <ConnectCard provided={connectAccount} connected={0} onConnected={() => accounts.reload()} />
      </div>
    );
  if (account === undefined)
    return (
      <p className="m-0 text-ui text-muted" role="status" data-repo-picker="reading-accounts">
        Reading connected accounts…
      </p>
    );

  // The daemon's facts (when asked) win over what the caller knew; the page works out no name or path itself.
  const waitingForPlacement =
    ask !== undefined && !placementFailed && questions.some(one => shown[one.owner]?.for !== one.key);
  const searching = plan.kind !== 'none';
  const base = list === undefined ? [] : list.repositories;
  const here =
    plan.kind === 'filter' ? matching(base, plan.words) : plan.kind === 'word' ? matching(base, [plan.word]) : base;
  const known = new Set(here.map(row => row.id));
  // The filter is at once; GitHub's hits come after it, never in place of it.
  const shownRows = [...here, ...(hits?.repositories ?? []).filter(row => !known.has(row.id))];
  const shownIds = new Set(shownRows.map(row => row.id));
  const drawnRows = typeof IntersectionObserver === 'undefined' ? shownRows : shownRows.slice(0, drawn);
  const hiddenTicks = [...ticks.keys()].filter(id => !shownIds.has(id)).length;
  const problem = list?.problem;
  const partial = problem !== undefined && problem.kind === 'partial' ? problem : undefined;
  // A problem with no rows to show says itself in the place of the rows; beside rows it is one quiet line (below).
  const listProblem =
    problem !== undefined && problem.kind !== 'partial' && list !== undefined && list.repositories.length === 0
      ? problemWords(problem, now())
      : undefined;
  const beside = problem !== undefined && listProblem === undefined ? problemWords(problem, now()) : undefined;
  const failure =
    read.phase === 'failed' ? failureWords(read.cause, account.login, now(), reasonOf(read.cause)) : listProblem;
  const logins = [...new Set([...ticks.values()].map(id => rows.find(row => row.id === id)?.login ?? account.login))];
  // The accounts with ticks, in the order they were ticked: the first one is the first group pressed.
  const tickOrder = [...new Set(ticks.values())];
  // A project without an account and ticks at two accounts: the first group's account is the one used later; say it before the press.
  const laterFromFirst =
    logins.length > 1 && Object.values(shown).every(one => one.answer.laterUses === undefined) ? logins[0] : undefined;

  const press = async (): Promise<void> => {
    setPressing(true);
    // A tick from another account after a reload is not in memory yet: read that account's list first.
    const missing = [...new Set([...ticks].filter(([id]) => !seen.current.has(id)).map(([, owner]) => owner))];
    for (const id of missing) {
      const owner = rows.find(row => row.id === id);
      if (owner === undefined) continue;
      try {
        take(await readRepositories(client, owner.id), owner);
      } catch {
        // Said below: what could not be found is counted, never dropped in silence.
      }
    }
    const picked = [...ticks.keys()].flatMap(id => {
      const one = seen.current.get(id);
      return one === undefined ? [] : [one];
    });
    setGone(ticks.size - picked.length);
    setPressing(false);
    const drawn: PressGroup[] = [];
    for (const one of [...questions].sort((x, y) => tickOrder.indexOf(x.owner) - tickOrder.indexOf(y.owner))) {
      const answer = shown[one.owner];
      if (one.ids.length > 0 && answer?.for === one.key)
        drawn.push({ accountId: one.owner, ids: one.ids, alsoTicked: one.also, placement: answer.answer });
    }
    // A project without an account, with ticks at two accounts: the FIRST group's account is the one used later; the later groups'
    // placements carry it, because the first press links it before they are pressed (the computer's own check then sees no change).
    const firstLogin = rows.find(row => row.id === drawn[0]?.accountId)?.login;
    const sent =
      drawn.length > 1 && firstLogin !== undefined && drawn.every(group => group.placement.laterUses === undefined)
        ? drawn.map((group, index) =>
            index === 0 ? group : { ...group, placement: { ...group.placement, laterUses: firstLogin } },
          )
        : drawn;
    if (picked.length > 0) {
      onAdd(picked, ask !== undefined && sent.length > 0 ? sent : undefined);
      // The computer took the press: a pressed id is no tick any more (the rows of the copy hold its fate, Try again lives there).
      const pressed = new Set(picked.map(one => one.repository.id));
      const left = new Map([...ticks].filter(([id]) => !pressed.has(id)));
      // Written now: the picker closes with the press, and its effect would not run any more.
      writeMemory(memoryKey, left);
      setTicks(left);
    }
  };

  return (
    <div className="grid gap-md" data-repo-picker="list">
      <div className="overflow-hidden rounded-md border border-border-soft" data-repo-card="">
        <AccountMenu rows={rows} current={account} onPick={setAccountId} onConnectAnother={() => setConnecting(true)} />
        <label className="flex items-center gap-2 border-t border-border-soft px-3">
          <Search size={16} className="shrink-0 text-muted" aria-hidden="true" />
          <input
            className="min-h-[44px] w-full border-0 bg-transparent text-fg outline-none"
            type="search"
            aria-label="Search repositories"
            placeholder="Search repositories"
            value={text}
            onChange={event => setText(event.target.value)}
            data-repo-search=""
          />
        </label>
        {read.phase === 'reading' ? (
          <p
            className="m-0 border-t border-border-soft px-3 py-3 text-ui text-muted"
            role="status"
            data-repo-reading=""
          >
            Reading @{account.login}&apos;s repositories…
          </p>
        ) : failure !== undefined ? (
          <div
            className="grid gap-xs border-t border-border-soft px-3 py-3"
            data-repo-problem={read.phase === 'failed' ? 'failed' : (problem?.kind ?? 'failed')}
            role="alert"
          >
            <p className="m-0 text-ui text-warn">{failure.words}</p>
            {failure.action === 'sign-in' ? (
              <div>
                <ConnectCard
                  provided={connectAccount}
                  connected={rows.length}
                  onConnected={() => load('refresh', account)}
                />
              </div>
            ) : failure.action === 'retry' ? (
              <div>
                <Button size="sm" className="min-h-[44px]" onClick={() => load('refresh', account)} data-repo-retry="">
                  Try again
                </Button>
              </div>
            ) : null}
          </div>
        ) : shownRows.length === 0 ? (
          <p className="m-0 border-t border-border-soft px-3 py-3 text-ui text-muted" data-repo-none="">
            {searching ? `Nothing named ${text.trim()}.` : 'No repositories are shown for this account.'}
          </p>
        ) : (
          <div className="max-h-[22rem] overflow-y-auto border-t border-border-soft" data-repo-rows="">
            {drawnRows.map(row => (
              <RepositoryRow
                key={row.id}
                row={row}
                word={smallWord(row, new Set(ticks.keys()), shownRows, effectiveContext)}
                ticked={ticks.has(row.id)}
                now={now()}
                onToggle={() =>
                  setTicks(current => {
                    const next = new Map(current);
                    if (next.has(row.id)) next.delete(row.id);
                    else next.set(row.id, seen.current.get(row.id)?.account.id ?? account.id);
                    return next;
                  })
                }
              />
            ))}
            {drawnRows.length < shownRows.length ? (
              <div key={drawn} ref={setEndMark} className="h-px" aria-hidden="true" data-repo-more="" />
            ) : null}
          </div>
        )}
        {list === undefined ? null : (
          <div
            className="flex items-center justify-between gap-2 border-t border-border-soft px-3 text-meta text-muted"
            data-repo-foot=""
          >
            <span>
              {read.phase === 'ready' && read.refreshing
                ? 'Reading again…'
                : footLine(list, shownRows.length, hiddenTicks, searching, searchFailed)}
            </span>
            <button
              type="button"
              className="-my-1 inline-flex size-11 shrink-0 items-center justify-end border-0 bg-transparent text-muted"
              aria-label="Refresh"
              onClick={() => load('refresh', account, true)}
              data-repo-refresh=""
            >
              <RefreshCw size={16} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
      {connecting ? (
        <div data-repo-connect="">
          <ConnectCard
            provided={connectAccount}
            connected={rows.length}
            onConnected={id => {
              setConnecting(false);
              setAccountId(id);
              accounts.reload();
            }}
          />
        </div>
      ) : null}
      {partial === undefined && beside === undefined ? null : (
        <p className="m-0 text-meta text-muted" data-repo-partial="">
          {partial === undefined ? beside?.words : partial.words}
          {beside?.action === 'sign-in' ? (
            <>
              {' '}
              <button type="button" className={TEXT_BUTTON} onClick={() => setConnecting(true)} data-repo-sign-in="">
                Sign in again
              </button>
            </>
          ) : null}
        </p>
      )}
      {list?.organisations
        .filter(org => org.seen === 0 && org.words !== undefined)
        .map(org => (
          <p className="m-0 text-meta text-muted" key={org.login} data-repo-org="">
            {org.words}
          </p>
        ))}
      {answerNow?.rows
        .filter(
          row =>
            row.words !== undefined && row.why !== 'in-project' && row.why !== 'on-computer' && row.why !== 'renamed',
        )
        .map(row => (
          <p className="m-0 text-meta text-warn" key={row.id} data-repo-row-note="">
            {row.words}
          </p>
        ))}
      {placementFailed ? (
        <p className="m-0 text-meta text-muted" data-repo-placement-failed="">
          Where the copies will lie could not be asked just now. It is asked again when you press.
        </p>
      ) : null}
      {gone > 0 ? (
        <p className="m-0 text-meta text-warn" role="status" data-repo-gone="">
          {gone === 1
            ? '1 chosen repository could not be found any more.'
            : `${gone} chosen repositories could not be found any more.`}
        </p>
      ) : null}
      <p className="m-0 text-meta text-muted" data-repo-before="">
        {beforePress(
          answerNow === undefined || answerNow.mode === 'own-folder'
            ? answerNow === undefined
              ? placement
              : { kind: 'folder', folder: answerNow.base }
            : { kind: 'straight', path: answerNow.rows[0]?.path ?? answerNow.base },
          logins.length === 0 ? [account.login] : logins,
          keyThere || answerNow?.key.present === true,
          answerNow?.laterUses !== undefined && answerNow.laterUses !== account.login
            ? answerNow.laterUses
            : laterFromFirst,
        )}
      </p>
      <div>
        <Button
          variant="primary"
          className="min-h-[44px] w-full sm:w-auto"
          disabled={ticks.size === 0 || waitingForPlacement}
          busy={busy || pressing || waitingForPlacement}
          onClick={() => void press()}
          data-repo-add=""
        >
          {buttonLabel(ticks.size, where)}
        </Button>
      </div>
      {onPasteLink === undefined ? null : (
        <p className="m-0 text-ui">
          <button type="button" className={TEXT_BUTTON_PLAIN} onClick={onPasteLink} data-repo-paste="">
            Paste a link
          </button>
        </p>
      )}
    </div>
  );
}
