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
import { ChoiceList, type ChoiceListOption } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { ChevronDown, Lock } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectsConnectAccount } from '../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import type { GitAccountRow } from '../create-project/accounts-api.ts';
import { ConnectCard } from '../create-project/connect-card.tsx';
import type { GitAccountsState } from '../create-project/use-git-accounts.ts';
import {
  beforePress,
  buttonLabel,
  failureWords,
  footLine,
  matching,
  type PickContext,
  type Placement,
  problemWords,
  searchPlan,
  sincePush,
  smallWord,
} from './pick-model.ts';
import {
  type PickableRepository,
  readRepositories,
  refreshRepositories,
  type RepositoryList,
  searchRepositories,
} from './repositories-api.ts';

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
  /** Where a copy will lie, as the daemon says it before the press. */
  readonly placement: Placement;
  /** The project already holds a key for the picked account: the key sentence goes. */
  readonly keyThere?: boolean;
  /** What the project holds already (ids linked, folder names taken). */
  readonly context: PickContext;
  /** Names the tick memory of this place (ids only, in the tab's session memory); absent = nothing is kept over a reload. */
  readonly memoryKey?: string;
  /** The press. */
  readonly onAdd: (picked: readonly PickedRepository[]) => void;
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
/** A finger needs 44 px. */
const TEXT_BUTTON = 'm-0 inline-flex min-h-[44px] items-center border-0 bg-transparent p-0 text-accent underline';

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

/** The account on top: a small menu, with the others and "Connect another account" inside it. */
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
  const [open, setOpen] = useState(false);
  return (
    <div className="grid gap-xs" data-repo-account-menu="">
      <button
        type="button"
        className="kt-btn justify-between"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
        data-repo-account=""
      >
        <span>
          @{current.login} <span className="text-muted">· GitHub</span>
        </span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open ? (
        <div role="menu" aria-label="GitHub account" className="grid gap-xs rounded-md border border-border-soft p-1">
          {rows
            .filter(row => row.id !== current.id)
            .map(row => (
              <button
                type="button"
                role="menuitem"
                key={row.id}
                className="kt-btn kt-btn--sm min-h-[44px] justify-start"
                onClick={() => {
                  setOpen(false);
                  onPick(row.id);
                }}
                data-repo-account-option={row.id}
              >
                @{row.login}
              </button>
            ))}
          <button
            type="button"
            role="menuitem"
            className="kt-btn kt-btn--sm min-h-[44px] justify-start"
            onClick={() => {
              setOpen(false);
              onConnectAnother();
            }}
            data-repo-connect-another=""
          >
            Connect another account
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function RepositoryPicker({
  client,
  accounts,
  connectAccount,
  where,
  placement,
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
  const [searchFailed, setSearchFailed] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [ticks, setTicks] = useState<Ticks>(() => readMemory(memoryKey));
  const [gone, setGone] = useState(0);
  const [pressing, setPressing] = useState(false);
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

  const list = read.phase === 'ready' ? read.list : undefined;
  const plan = useMemo(() => searchPlan(text), [text]);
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

  const searching = plan.kind !== 'none';
  const base = list === undefined ? [] : list.repositories;
  const here =
    plan.kind === 'filter' ? matching(base, plan.words) : plan.kind === 'word' ? matching(base, [plan.word]) : base;
  const known = new Set(here.map(row => row.id));
  // The filter is at once; GitHub's hits come after it, never in place of it.
  const shownRows = [...here, ...(hits?.repositories ?? []).filter(row => !known.has(row.id))];
  const shownIds = new Set(shownRows.map(row => row.id));
  const hiddenTicks = [...ticks.keys()].filter(id => !shownIds.has(id)).length;
  const optionsList: readonly ChoiceListOption[] = shownRows.map(row => {
    const word = smallWord(row, new Set(ticks.keys()), shownRows, context);
    return {
      id: String(row.id),
      title: row.name,
      value: [row.owner, sincePush(row.pushedAt, now()), ...(word === undefined ? [] : [word])].join(' · '),
      ...(row.private ? { icon: <Lock size={14} aria-label="private" /> } : {}),
    };
  });
  const problem = list?.problem;
  const partial = problem !== undefined && problem.kind === 'partial' ? problem : undefined;
  const listProblem =
    problem !== undefined && problem.kind !== 'partial' && list !== undefined && list.repositories.length === 0
      ? problemWords(problem, now())
      : undefined;
  const failure =
    read.phase === 'failed' ? failureWords(read.cause, account.login, now(), reasonOf(read.cause)) : listProblem;
  const logins = [...new Set([...ticks.values()].map(id => rows.find(row => row.id === id)?.login ?? account.login))];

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
    if (picked.length > 0) onAdd(picked);
  };

  return (
    <div className="grid gap-md" data-repo-picker="list">
      <AccountMenu rows={rows} current={account} onPick={setAccountId} onConnectAnother={() => setConnecting(true)} />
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
      <input
        className="kt-input min-h-control w-full"
        type="search"
        aria-label="Search repositories"
        placeholder="Search repositories"
        value={text}
        onChange={event => setText(event.target.value)}
        data-repo-search=""
      />
      {read.phase === 'reading' ? (
        <p className="m-0 text-ui text-muted" role="status" data-repo-reading="">
          Reading @{account.login}&apos;s repositories…
        </p>
      ) : failure !== undefined ? (
        <div
          className="grid gap-xs"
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
        <p className="m-0 text-ui text-muted" data-repo-none="">
          {searching ? `Nothing named ${text.trim()}.` : 'No repositories are shown for this account.'}
        </p>
      ) : (
        <div className="max-h-[22rem] overflow-y-auto" data-repo-rows="">
          <ChoiceList
            mode="many"
            label="Repositories"
            groups={[{ id: 'repos', label: 'Repositories', options: optionsList }]}
            value={[...ticks.keys()].filter(id => shownIds.has(id)).map(String)}
            onChange={ids => {
              // The set of ids is the page's truth: a row toggled here is added or removed; hidden ticks stay.
              const ticked = new Set(ids.map(Number));
              setTicks(current => {
                const next = new Map(current);
                for (const row of shownRows) {
                  if (ticked.has(row.id) && !next.has(row.id))
                    next.set(row.id, seen.current.get(row.id)?.account.id ?? account.id);
                  if (!ticked.has(row.id) && next.has(row.id)) next.delete(row.id);
                }
                return next;
              });
            }}
          />
        </div>
      )}
      {list === undefined ? null : (
        <p className="m-0 flex flex-wrap items-center gap-xs text-meta text-muted" data-repo-foot="">
          <span>
            {read.phase === 'ready' && read.refreshing
              ? 'Reading again…'
              : footLine(list, shownRows.length, hiddenTicks, searching, searchFailed)}
          </span>
          <button
            type="button"
            className={TEXT_BUTTON}
            onClick={() => load('refresh', account, true)}
            data-repo-refresh=""
          >
            Refresh
          </button>
        </p>
      )}
      {partial === undefined ? null : (
        <p className="m-0 text-meta text-muted" data-repo-partial="">
          {partial.words}
        </p>
      )}
      {list?.organisations
        .filter(org => org.seen === 0 && org.words !== undefined)
        .map(org => (
          <p className="m-0 text-meta text-muted" key={org.login} data-repo-org="">
            {org.words}
          </p>
        ))}
      {gone > 0 ? (
        <p className="m-0 text-meta text-warn" role="status" data-repo-gone="">
          {gone === 1
            ? '1 chosen repository could not be found any more.'
            : `${gone} chosen repositories could not be found any more.`}
        </p>
      ) : null}
      <p className="m-0 text-meta text-muted" data-repo-before="">
        {beforePress(placement, logins.length === 0 ? [account.login] : logins, keyThere)}
      </p>
      <div>
        <Button
          variant="primary"
          disabled={ticks.size === 0}
          busy={busy || pressing}
          onClick={() => void press()}
          data-repo-add=""
        >
          {buttonLabel(ticks.size, where)}
        </Button>
      </div>
      {onPasteLink === undefined ? null : (
        <p className="m-0 text-meta">
          <button type="button" className={TEXT_BUTTON} onClick={onPasteLink} data-repo-paste="">
            Paste a link
          </button>
        </p>
      )}
    </div>
  );
}
