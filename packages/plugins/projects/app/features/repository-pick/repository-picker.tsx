/**
 * REPOSITORY PICKER: choose repositories from a list instead of pasting links. One piece, placed by whoever owns the page (the empty
 * project's question, the project's repositories under More, the setup's "Which repositories?"): account on top, search, the rows, one
 * button that counts, and the two quiet links. It owns no tab and no page.
 *
 * - The accounts are the connected ones (`useGitAccounts`); none = the place of the list holds "Connect GitHub" (Git accounts' own card),
 *   and when it connects, the list stands there by itself.
 * - The list is the daemon's (`repositories-api.ts`), newest push first; a failure is said in the place of the rows and is NEVER an empty list.
 * - The ticks are a set of GitHub ids. They stay over a search, another account and a reload (ids only, in this tab's session memory).
 *   NOTHING stands between the search and the first row: room for a first "Choose all" row later, not built.
 * - Before the press, one grey text says where each copy will lie (the daemon's word, passed in) and that the key is used by all ferrets.
 * - The press hands the ticked repositories (with their account) to `onAdd`; the copy and its rows are `RepositoryCopies`.
 */
import { ChoiceList, type ChoiceListOption } from '@ferretry/app';
import { Button, SegmentedChoice } from '@ferretry/app/ui';
import { Lock } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectsConnectAccount } from '../../../contract/index.ts';
import { reasonOf, type ProjectsClient } from '../../lib/client.ts';
import type { GitAccountRow } from '../create-project/accounts-api.ts';
import { ConnectCard } from '../create-project/connect-card.tsx';
import type { GitAccountsState } from '../create-project/use-git-accounts.ts';
import {
  beforePress,
  buttonLabel,
  footLine,
  matching,
  type PickContext,
  type Placement,
  problemWords,
  searchPlan,
  sincePush,
  smallWord,
  toggled,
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

type Read =
  | { readonly phase: 'reading' }
  | { readonly phase: 'ready'; readonly list: RepositoryList }
  | { readonly phase: 'failed'; readonly words: string };

/** How long the person stops typing before one word is sent to GitHub. */
const SEARCH_PAUSE_MS = 300;

const readMemory = (key: string | undefined): readonly number[] => {
  if (key === undefined) return [];
  try {
    const raw = window.sessionStorage.getItem(`fy.repopick.${key}`);
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is number => Number.isInteger(id)) : [];
  } catch {
    return [];
  }
};

const writeMemory = (key: string | undefined, ids: ReadonlySet<number>): void => {
  if (key === undefined) return;
  try {
    window.sessionStorage.setItem(`fy.repopick.${key}`, JSON.stringify([...ids]));
  } catch {
    // A tab that cannot keep it keeps the ticks for as long as the page lives.
  }
};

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
  const [ticks, setTicks] = useState<ReadonlySet<number>>(() => new Set(readMemory(memoryKey)));
  // Every repository seen, by id, with the account it came from: the ticks outlive the list on screen.
  const seen = useRef(new Map<number, PickedRepository>());

  const take = useCallback((list: RepositoryList, owner: GitAccountRow): void => {
    for (const repository of list.repositories) seen.current.set(repository.id, { account: owner, repository });
  }, []);

  const load = useCallback(
    (how: 'read' | 'refresh', owner: GitAccountRow): void => {
      setRead({ phase: 'reading' });
      setHits(undefined);
      const call = how === 'read' ? readRepositories : refreshRepositories;
      void call(client, owner.id).then(
        list => {
          take(list, owner);
          setRead({ phase: 'ready', list });
        },
        (cause: unknown) => setRead({ phase: 'failed', words: reasonOf(cause) }),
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

  // A search: one word asks GitHub for more than the list holds (after a pause); two words filter what is here.
  const plan = useMemo(() => searchPlan(text), [text]);
  useEffect(() => {
    if (plan.kind !== 'word' || account === undefined) {
      setHits(undefined);
      return undefined;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = (): void => {
      if (!live) return;
      void searchRepositories(client, account.id, plan.word).then(
        list => {
          if (!live) return;
          take(list, account);
          setHits(list);
        },
        () => live && setHits(undefined),
      );
    };
    if (wait === undefined) timer = setTimeout(ask, SEARCH_PAUSE_MS);
    else void wait(SEARCH_PAUSE_MS).then(ask);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [plan, account, client, take, wait]);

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

  const list = read.phase === 'ready' ? read.list : undefined;
  const base = hits ?? list;
  const shownRows =
    base === undefined ? [] : plan.kind === 'filter' ? matching(base.repositories, plan.words) : base.repositories;
  const shownIds = new Set(shownRows.map(row => row.id));
  const hiddenTicks = [...ticks].filter(id => !shownIds.has(id)).length;
  const searching = plan.kind !== 'none';
  const picked = [...ticks].flatMap(id => {
    const one = seen.current.get(id);
    return one === undefined ? [] : [one];
  });
  const options: readonly ChoiceListOption[] = shownRows.map(row => {
    const word = smallWord(row, ticks, shownRows, context);
    return {
      id: String(row.id),
      title: row.name,
      value: [row.owner, sincePush(row.pushedAt, now()), ...(word === undefined ? [] : [word])].join(' · '),
      ...(row.private ? { icon: <Lock size={14} aria-label="private" /> } : {}),
    };
  });
  const problem = list?.problem;
  const unreadable =
    read.phase === 'failed' || (problem !== undefined && problem.kind !== 'partial' && shownRows.length === 0);
  const words = read.phase === 'failed' ? undefined : problem === undefined ? undefined : problemWords(problem, now());

  return (
    <div className="grid gap-md" data-repo-picker="list">
      {rows.length > 1 ? (
        <SegmentedChoice
          label="GitHub account"
          layout="fit"
          options={rows.map(row => ({ value: row.id, label: `@${row.login}` }))}
          value={account.id}
          onChange={setAccountId}
        />
      ) : (
        <p className="m-0 text-ui" data-repo-account="">
          @{account.login} <span className="text-muted">· GitHub</span>
        </p>
      )}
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
      ) : unreadable ? (
        <div className="grid gap-xs" data-repo-problem={problem?.kind ?? 'failed'} role="alert">
          <p className="m-0 text-ui text-warn">
            {words === undefined ? (read.phase === 'failed' ? read.words : '') : words.words}
          </p>
          {words?.action === 'sign-in' ? (
            <div>
              <ConnectCard
                provided={connectAccount}
                connected={rows.length}
                onConnected={() => load('refresh', account)}
              />
            </div>
          ) : (
            <div>
              <Button size="sm" onClick={() => load('refresh', account)} data-repo-retry="">
                Try again
              </Button>
            </div>
          )}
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
            groups={[{ id: 'repos', label: 'Repositories', options }]}
            value={[...ticks].filter(id => shownIds.has(id)).map(String)}
            onChange={ids => {
              // The set of ids is the page's truth: a row toggled here is added or removed; hidden ticks stay.
              const here = new Set(ids.map(Number));
              setTicks(current => {
                let next = current;
                for (const id of shownIds) if (here.has(id) !== next.has(id)) next = toggled(next, id);
                return next;
              });
            }}
          />
        </div>
      )}
      {list === undefined ? null : (
        <p className="m-0 flex flex-wrap items-center gap-xs text-meta text-muted" data-repo-foot="">
          <span>{footLine(base ?? list, shownRows.length, hiddenTicks, searching)}</span>
          <button
            type="button"
            className="m-0 border-0 bg-transparent p-0 text-accent underline"
            onClick={() => load('refresh', account)}
            data-repo-refresh=""
          >
            Refresh
          </button>
        </p>
      )}
      {list?.organisations
        .filter(org => org.seen === 0 && org.words !== undefined)
        .map(org => (
          <p className="m-0 text-meta text-muted" key={org.login} data-repo-org="">
            {org.words}
          </p>
        ))}
      <p className="m-0 text-meta text-muted" data-repo-before="">
        {beforePress(placement, account.login, keyThere)}
      </p>
      <div>
        <Button
          variant="primary"
          disabled={picked.length === 0}
          busy={busy}
          onClick={() => onAdd(picked)}
          data-repo-add=""
        >
          {buttonLabel(picked.length, where)}
        </Button>
      </div>
      {onPasteLink === undefined ? null : (
        <p className="m-0 text-meta">
          <button
            type="button"
            className="m-0 border-0 bg-transparent p-0 text-accent underline"
            onClick={onPasteLink}
            data-repo-paste=""
          >
            Paste a link
          </button>
        </p>
      )}
    </div>
  );
}
