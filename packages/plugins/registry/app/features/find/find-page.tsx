/**
 * FIND: one search box over every list (https://ferretry-registry.pages.dev/add-and-find/).
 *
 * - One search box; kind chips; list chips; a "Downloaded" switch. Each is a toggle button, so a keyboard and a screen
 *   reader get the same controls.
 * - A row says its name, one line of text, which list it is from, signed or not, and whether it is downloaded or has an
 *   update. Download opens the EXISTING review sheet (`SharedItemSheet`): nothing installs from the row itself.
 * - A late or failed list is one quiet line with its name; every other list's rows stay.
 * - First run, nothing found, still indexing and offline each have their own sentence and one next step. While any list is
 *   still being read for the first time, that is said beside the rows too, and the count says it is a count so far.
 * - What is typed, the kind, the list and "Downloaded" live in the address (`address`), so a refresh, Back and a shared link
 *   land on the same search.
 * - The registries this browser has joined are read here too (over its own membership, never through the machine), so an
 *   item nobody downloaded to the machine is still found; the same item from both shows once.
 * - Fast with thousands of rows: the engine answers a page of 50 at a time and "Show more" adds the next, so only what was asked for
 *   is drawn, and a footer of fixed height means loading a page moves nothing. (`content-visibility` was tried and dropped: its
 *   paint containment cuts a theme's shadow off at the row's edge.)
 *
 * Everything a list wrote is plain text here: a name, a line, a list's name and a note are only ever text nodes.
 */

import { PluginSign, WebCryptoRelayCrypto, type RelayCrypto } from '@ferretry/app';
import { Button, EmptyFerret } from '@ferretry/app/ui';
import { Search } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { RegistryFindItem } from '../../../contract/index.ts';
import type { FindAddress } from '../../lib/find-address.ts';
import type { RegistryClient } from '../../lib/registry-client.ts';
import { exportRegistry } from '../registries/registries-api.ts';
import type { InstallHost } from '../registries/install-from-file-sheet.tsx';
import { PublicInstallSheet, type PublicInstallStart } from '../registries/public-install-sheet.tsx';
import { type InstallMachine, SharedItemSheet } from '../shared/shared-item-sheet.tsx';
import { readFindOpening } from './find-api.ts';
import { LIVE_TIMEOUT_MS, type LiveTarget, mergeFind, mergeLists } from './find-live.ts';
import {
  nothingToOpen,
  type Opening,
  openOwnItem,
  openPublicFindItem,
  openSharedItem,
  type OwnRegistryExport,
  type SharedPort,
} from './find-open.ts';
import {
  CANNOT_REVIEW,
  DOWNLOADED_FILTER,
  EMPTY_FILTER,
  type EmptyState,
  FAILED_BESIDE_ROWS,
  INDEXING_BESIDE_ROWS,
  emptyState,
  ferretOf,
  FIND_PLACEHOLDER,
  FIND_SEARCH_LABEL,
  FIND_TITLE,
  findRow,
  isNarrowed,
  KIND_CHIPS,
  KIND_FILTER_LABEL,
  type KindFilter,
  LIST_FILTER_LABEL,
  listChips,
  listLines,
  LOADING_MORE,
  LOADING_RESULTS,
  OPENING,
  RESULTS_LABEL,
  resultsSummary,
  SHOW_MORE,
} from './find-model.ts';
import { DEFAULT_POLL_MS, useFind } from './use-find.ts';
import { useFindLive } from './use-find-live.ts';

const GUTTER_CLASS = 'px-4 sm:px-5';
/** The width of the app's other list pages (Add skills). */
const COLUMN_CLASS = 'w-full max-w-[680px]';
/** The footer holds this height whatever it shows, so a page arriving never moves the list. */
const FOOTER_CLASS = 'flex min-h-9 items-center';
const SEARCH_DEBOUNCE_MS = 250;

export interface FindPageProps {
  readonly client: RegistryClient;
  /** The filter the address names, and how to write a new one: typing replaces the entry, picking adds one. */
  readonly address: FindAddress;
  /** The member side of "which registries this browser joined": the review sheet reads an item through it. */
  readonly members: SharedPort;
  readonly machines: readonly InstallMachine[];
  readonly installHost?: InstallHost;
  /** "Add a registry": the first-run next step. */
  readonly onAddRegistry: () => void;
  /** Replaces how a row finds its review sheet. A test and harness seam; the default asks the engine. */
  readonly open?: (item: RegistryFindItem) => Promise<Opening>;
  /** Replaces how an item of a registry THIS machine publishes finds its review sheet: its own signed export. */
  readonly exportOwn?: OwnRegistryExport;
  /** Replaces the wall clock behind "last read 3 hours ago". */
  readonly now?: () => number;
  /** How long a joined registry has to answer before the page names it as late and goes on. */
  readonly liveTimeoutMs?: number;
  readonly debounceMs?: number;
  readonly pollMs?: number;
}

export function FindPage({
  client,
  address,
  members,
  machines,
  installHost,
  onAddRegistry,
  open,
  exportOwn,
  now = Date.now,
  liveTimeoutMs = LIVE_TIMEOUT_MS,
  debounceMs = SEARCH_DEBOUNCE_MS,
  pollMs = DEFAULT_POLL_MS,
}: FindPageProps) {
  const searchId = useId();
  const { filter } = address;
  const changeRef = useRef(address.change);
  changeRef.current = address.change;
  const [typed, setTyped] = useState(filter.q);
  /** The last text this page wrote to the address: an address that says something else was moved by Back or a link. */
  const sent = useRef(filter.q);
  const [opening, setOpening] = useState<string | null>(null);
  const [sentence, setSentence] = useState<string | null>(null);
  const [publicStart, setPublicStart] = useState<PublicInstallStart | null | undefined>(undefined);
  const [shown, setShown] = useState<{
    readonly opening: Extract<Opening, { kind: 'sheet' }>;
  } | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // The address moved under what is typed (Back, Forward, a shared link): the box shows what it says now.
  useEffect(() => {
    if (filter.q === sent.current) return;
    sent.current = filter.q;
    setTyped(filter.q);
  }, [filter.q]);

  // What is typed reaches the address a moment after the last key, replacing the entry it is on; Enter does not wait.
  useEffect(() => {
    if (typed === filter.q) return undefined;
    const timer = setTimeout(() => {
      sent.current = typed;
      changeRef.current({ ...filter, q: typed }, 'replace');
    }, debounceMs);
    return () => clearTimeout(timer);
  }, [typed, filter, debounceMs]);

  /** Picking a filter adds an entry, so Back undoes the pick. */
  const pick = (patch: Partial<typeof filter>): void => changeRef.current({ ...filter, ...patch }, 'push');

  const live = useFindLive(members, now, liveTimeoutMs);
  const liveFacts = useMemo(
    () => ({
      settled: live.settled,
      ready: new Set(live.lists.filter(list => list.state === 'ready').map(list => list.id)),
    }),
    [live.settled, live.lists],
  );
  const find = useFind(client, filter, pollMs, liveFacts);
  const merged = useMemo(
    () => mergeFind(find.rows, find.next !== undefined, live.rows, filter),
    [find.rows, find.next, live.rows, filter],
  );
  const rows = useMemo(
    () => merged.map(entry => findRow(entry.item, live.settled ? entry.phone : undefined)),
    [merged, live.settled],
  );
  const targets = useMemo(
    () =>
      new Map<string, LiveTarget>(
        merged.flatMap(entry => (entry.live === undefined ? [] : [[entry.item.id, entry.live]])),
      ),
    [merged],
  );
  const lists = useMemo(() => mergeLists(find.lists, live.lists), [find.lists, live.lists]);
  const chips = useMemo(() => listChips(lists.chips, filter.list), [lists.chips, filter.list]);
  const lines = useMemo(() => listLines(lists.lines, now()), [lists.lines, now]);
  /** Some list is still being read for the first time: the machine's index, or a registry this browser joined. */
  const indexing = find.indexing || live.reading;

  // A list that is no longer one (the machine refused the read, or neither it nor a joined registry has it) is dropped from
  // the address, so the page never keeps a filter nobody can still pick.
  useEffect(() => {
    if (filter.list === 'all') return;
    const unsure = !live.settled || live.lists.some(list => list.state !== 'ready');
    const gone = find.answered && !find.loading && !unsure && !lists.chips.some(list => list.id === filter.list);
    if (find.failure === 'failed' || gone) changeRef.current({ ...filter, list: 'all' }, 'replace');
  }, [filter, find.answered, find.loading, find.failure, live.settled, live.lists, lists.chips]);

  const crypto = useMemo<RelayCrypto>(() => installHost?.crypto ?? new WebCryptoRelayCrypto(), [installHost?.crypto]);
  const defaultOpen = useCallback(
    async (item: RegistryFindItem): Promise<Opening> => {
      // A registry this browser joined, read over that membership: the machine is not asked about it.
      const joined = targets.get(item.id);
      if (joined !== undefined) return await openSharedItem(members, joined);
      const opened = await readFindOpening(client, item.id);
      const target = opened.open;
      if (target?.sheet === 'public-item') return openPublicFindItem(opened);
      if (target?.sheet !== 'shared-item') return nothingToOpen();
      // This machine's own registry: the owner's way in, with every gate the file path has. No membership is needed.
      if (item.list.type === 'yours')
        return await openOwnItem(
          exportOwn ?? ((registryId, itemId) => exportRegistry(client, registryId, { itemIds: [itemId] })),
          crypto,
          target,
          item.list.name,
        );
      return await openSharedItem(members, target);
    },
    [client, members, targets, exportOwn, crypto],
  );

  const download = async (item: RegistryFindItem): Promise<void> => {
    setOpening(item.id);
    setSentence(null);
    try {
      const result = await (open ?? defaultOpen)(item);
      if (result.kind === 'sheet') setShown({ opening: result });
      else if (result.kind === 'public' && machines[0] !== undefined) setPublicStart(result.start);
      else if (result.kind === 'public') setSentence('Choose a machine before opening a public review.');
      else setSentence(result.sentence);
    } catch {
      // A route the machine does not have, or an answer this screen cannot read: one line, never a guess.
      setSentence(CANNOT_REVIEW);
    } finally {
      setOpening(null);
    }
  };

  const clearFilters = (): void => {
    setTyped('');
    sent.current = '';
    changeRef.current(EMPTY_FILTER, 'push');
  };

  const failure = find.failure;
  const empty: EmptyState | null =
    find.loading || rows.length > 0
      ? null
      : emptyState({
          filter,
          answer: find.answered || indexing ? { lists: lists.lines, indexing } : undefined,
          failure,
        });

  const emptyPose = empty === null ? undefined : ferretOf(empty.kind);

  const act = (state: EmptyState): void => {
    if (state.next.action === 'add-registry') onAddRegistry();
    else if (state.next.action === 'clear-filters') clearFilters();
    else {
      find.retry();
      live.refresh();
    }
  };

  // Arrow keys walk the download buttons; ArrowUp from the first goes back to the search box.
  const walk = (event: KeyboardEvent<HTMLUListElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-find-download]') ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    if (event.key === 'ArrowDown') buttons[Math.min(at + 1, buttons.length - 1)]?.focus();
    else if (at === 0) searchRef.current?.focus();
    else buttons[at - 1]?.focus();
  };

  // A screen that says why it is empty does not also say "0 results"; a count taken while lists are still being read says so.
  const status = find.loading
    ? LOADING_RESULTS
    : empty !== null
      ? ''
      : resultsSummary(rows.length, find.next !== undefined, indexing);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-find="">
      <div className={`min-h-0 flex-1 overflow-y-auto overscroll-y-contain scroll-thin py-4 ${GUTTER_CLASS}`}>
        <div className={`${COLUMN_CLASS} flex min-w-0 flex-col gap-md`}>
          <header className="flex min-w-0 flex-wrap items-center justify-between gap-xs">
            <h1 className="m-0 text-lg font-semibold text-fg">{FIND_TITLE}</h1>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={machines.length === 0}
              onClick={() => setPublicStart(null)}
              data-find-open-address=""
            >
              Open an address…
            </Button>
          </header>

          <search className="flex min-w-0 flex-col gap-xs">
            <form
              className="flex min-w-0 flex-col gap-xs"
              onSubmit={event => {
                event.preventDefault();
                sent.current = typed;
                changeRef.current({ ...filter, q: typed }, 'replace');
              }}
            >
              <label htmlFor={searchId} className="sr-only">
                {FIND_SEARCH_LABEL}
              </label>
              <div className="relative min-w-0">
                <Search
                  size={14}
                  aria-hidden
                  className="pointer-events-none absolute left-control-x top-1/2 -translate-y-1/2 text-muted"
                />
                <input
                  id={searchId}
                  ref={searchRef}
                  type="search"
                  autoComplete="off"
                  spellCheck={false}
                  className="kt-input w-full !pl-9"
                  placeholder={FIND_PLACEHOLDER}
                  value={typed}
                  maxLength={200}
                  onChange={event => setTyped(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === 'ArrowDown') {
                      const first = listRef.current?.querySelector<HTMLButtonElement>('button[data-find-download]');
                      if (first !== null && first !== undefined) {
                        event.preventDefault();
                        first.focus();
                      }
                    }
                  }}
                  data-find-search=""
                />
              </div>
            </form>
          </search>

          <div className="flex min-w-0 flex-col gap-xs" data-find-filters="">
            <Chips<KindFilter>
              label={KIND_FILTER_LABEL}
              chips={KIND_CHIPS}
              value={filter.kind}
              onChange={kind => pick({ kind })}
              extra={
                <button
                  type="button"
                  className="kt-tab shrink-0 justify-center !px-xs aria-pressed:font-semibold aria-pressed:text-fg"
                  aria-pressed={filter.downloaded}
                  onClick={() => pick({ downloaded: !filter.downloaded })}
                  data-find-downloaded=""
                >
                  {DOWNLOADED_FILTER}
                </button>
              }
            />
            {chips.length > 2 ? (
              <Chips<string>
                label={LIST_FILTER_LABEL}
                chips={chips}
                value={filter.list}
                onChange={list => pick({ list })}
              />
            ) : null}
          </div>

          {lines.length === 0 ? null : (
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0" data-find-lines="">
              {lines.map(line => (
                <li key={line} className="break-words text-meta text-muted">
                  {line}
                </li>
              ))}
            </ul>
          )}

          {sentence === null ? null : (
            <p className="m-0 break-words text-cell text-muted" role="status" data-find-sentence="">
              {sentence}
            </p>
          )}

          <p className="m-0 text-meta text-muted" role="status" aria-live="polite" data-find-status="">
            {status}
          </p>

          {indexing && rows.length > 0 && !find.loading ? (
            <p className="m-0 break-words text-meta text-muted" role="status" data-find-indexing="">
              {INDEXING_BESIDE_ROWS}
            </p>
          ) : null}

          {failure !== undefined && rows.length > 0 ? (
            <p className="m-0 break-words text-meta text-muted" role="status" data-find-failed-beside="">
              {FAILED_BESIDE_ROWS}
            </p>
          ) : null}

          {empty !== null ? (
            <div
              className={`kt-panel flex min-w-0 flex-col gap-xs px-control-x py-3 ${emptyPose === undefined ? 'items-start' : 'items-center text-center'}`}
              data-find-empty={empty.kind}
            >
              {emptyPose === undefined ? null : <EmptyFerret pose={emptyPose} />}
              <p className="m-0 break-words text-cell text-fg">{empty.sentence}</p>
              <Button type="button" size="sm" onClick={() => act(empty)} data-find-next={empty.next.action}>
                {empty.next.label}
              </Button>
            </div>
          ) : (
            <div
              aria-busy={find.loading}
              className={find.loading ? 'opacity-60 transition-opacity' : 'transition-opacity'}
              data-find-results=""
            >
              {rows.length === 0 ? (
                <div className="flex flex-col gap-xs" aria-hidden data-find-skeleton="">
                  {[0, 1, 2, 3].map(index => (
                    <div key={index} className="kt-panel h-[84px]" />
                  ))}
                </div>
              ) : (
                <ul
                  ref={listRef}
                  aria-label={RESULTS_LABEL}
                  className="m-0 flex list-none flex-col gap-xs p-0"
                  onKeyDown={walk}
                >
                  {rows.map(row => (
                    <li key={row.id} className="min-w-0" data-find-row={row.id}>
                      <article className="kt-panel grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-x-xs gap-y-1 px-control-x py-2">
                        <div className="col-span-2 flex min-w-0 flex-col gap-0.5 sm:col-span-1">
                          <h2 className="m-0 flex min-w-0 items-center gap-xs text-cell font-semibold text-fg">
                            {row.item.kind === 'plugin' ? <PluginSign name={row.name} /> : null}
                            <span className="min-w-0 truncate">
                              {row.name}
                              {row.version === undefined ? null : (
                                <span className="font-normal text-muted"> {row.version}</span>
                              )}
                            </span>
                          </h2>
                          {row.summary === undefined ? null : (
                            <p className="m-0 line-clamp-2 break-words text-meta text-muted">{row.summary}</p>
                          )}
                          <p className="m-0 truncate text-meta text-muted">{row.from}</p>
                        </div>
                        <ul
                          className="m-0 flex min-w-0 list-none flex-wrap items-center gap-xs p-0"
                          aria-label="Status"
                        >
                          {row.badges.map(badge => (
                            <li key={badge}>
                              <span className="kt-badge" data-tone={tone(badge)}>
                                <span className="kt-badge__text">{badge}</span>
                              </span>
                            </li>
                          ))}
                        </ul>
                        {row.action === undefined ? null : (
                          <Button
                            type="button"
                            size="sm"
                            busy={opening === row.id}
                            busyLabel={OPENING}
                            disabled={opening !== null && opening !== row.id}
                            onClick={() => void download(row.item)}
                            className="col-start-2 sm:row-span-2 sm:row-start-1 sm:self-start"
                            data-find-download=""
                          >
                            {row.action}
                            <span className="sr-only"> {row.name}</span>
                          </Button>
                        )}
                      </article>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {find.moreFailed ? (
            <p className="m-0 break-words text-cell text-muted" data-find-more-failed="">
              Could not load more. {''}
              <Button type="button" size="sm" variant="quiet" onClick={find.loadMore}>
                Try again
              </Button>
            </p>
          ) : null}
          <div className={FOOTER_CLASS} data-find-footer="">
            {find.next === undefined || find.moreFailed ? null : (
              <Button
                type="button"
                size="sm"
                busy={find.loadingMore}
                busyLabel={LOADING_MORE}
                onClick={find.loadMore}
                data-find-more=""
              >
                {SHOW_MORE}
              </Button>
            )}
          </div>
          {isNarrowed(filter) && rows.length > 0 ? (
            <div>
              <Button type="button" size="sm" variant="quiet" className="kt-btn--flush-start" onClick={clearFilters}>
                Clear filters
              </Button>
            </div>
          ) : null}
        </div>
      </div>
      {shown === null ? null : (
        <SharedItemSheet
          shown={shown.opening.shown}
          publisherLabel={shown.opening.publisherLabel}
          machines={machines}
          {...(installHost === undefined ? {} : { installHost })}
          onClose={() => setShown(null)}
        />
      )}
      {publicStart === undefined || machines[0] === undefined ? null : (
        <PublicInstallSheet
          connection={machines[0].connection}
          {...(installHost === undefined ? {} : { host: installHost })}
          {...(publicStart === null ? {} : { initial: publicStart })}
          onClose={() => setPublicStart(undefined)}
        />
      )}
    </div>
  );
}

/** Only what is unusual is a badge: Downloaded reads green, Not signed amber. Words carry the meaning, never the colour. */
function tone(badge: string): 'ok' | 'warn' | undefined {
  if (badge === 'Downloaded') return 'ok';
  if (badge === 'Not signed') return 'warn';
  return undefined;
}

function Chips<K extends string>({
  label,
  chips,
  value,
  onChange,
  extra,
}: {
  readonly label: string;
  readonly chips: readonly { readonly key: K; readonly label: string }[];
  readonly value: K;
  readonly onChange: (next: K) => void;
  readonly extra?: ReactNode;
}) {
  return (
    <div
      aria-label={label}
      className="scroll-thin -mx-1 flex min-w-0 flex-nowrap gap-xs overflow-x-auto px-1 pb-1"
      role="toolbar"
    >
      {chips.map(chip => (
        <button
          key={chip.key}
          type="button"
          className="kt-tab shrink-0 justify-center !px-xs aria-pressed:font-semibold aria-pressed:text-fg"
          aria-pressed={chip.key === value}
          onClick={() => onChange(chip.key)}
          data-find-chip={chip.key}
        >
          <span className="whitespace-nowrap">{chip.label}</span>
        </button>
      ))}
      {extra}
    </div>
  );
}
