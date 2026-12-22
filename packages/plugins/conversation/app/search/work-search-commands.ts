/**
 * WORK SEARCH IN THE COMMAND BAR (lead decision Q10): the cards and asks the daemon's body-text index finds for what the
 * reader typed, as entries of the shell's command bar. Today's palette asked `GET /v1/search` itself; the shell holds
 * no feature now, so Conversation contributes this source (`shell.commands`) and the bar lists it beside its own.
 *
 * Today's rules hold: one request per pause in typing (`WORK_SEARCH_DEBOUNCE_MS`), a new request abandons the one in
 * flight, and THE LAST ANSWER STAYS while the next loads, so the rows a reader was about to pick never vanish under
 * their pointer. The source is built per daemon, so one machine's cards are never offered under another's name.
 */

import type { CommandBarAnswer, CommandBarEntry, CommandBarFilter } from '@ferretry/app/ui';
import type { PluginCommandContext } from '@ferretry/app';
import { formatReference } from '@ferretry/app';
import {
  CONVERSATION_ASK_OWNERS_HOOK,
  CONVERSATION_WORK_PROJECT_HANDLES_HOOK,
  CONVERSATION_WORK_PROJECT_NAMES_HOOK,
  type ConversationNameList,
  isConversationNameList,
  type WorkHit,
  type WorkKind,
  type WorkSearchResponse,
} from '../../contract/index.ts';
import {
  WORK_SEARCH_DEBOUNCE_MS,
  WORK_SEARCH_MIN_LENGTH,
  type WorkSearchPort,
  workHitDescription,
  workHitKey,
  workProjectLabel,
  workSearchPort,
} from './work-search.ts';
import { takeProjectWord } from './project-word.ts';

/** How many hits one search asks for (today's palette asked the same). */
export const WORK_SEARCH_LIMIT = 20;

/** The most rows of each kind the bar lists (today's palette showed six of each while both kinds were listed). */
export const MAX_WORK_ROWS_PER_KIND = 6;

/** The words the bar shows while the daemon's search is still out (today's palette said the same). */
const WORK_PENDING_LINE = 'Searching tasks and agenda…';

/**
 * The words the bar shows while the daemon says its index is still being filled (`building`) or that it ran out of time (`partial`):
 * what is listed is what is ready, never a finished answer, and the bar asks again.
 */
export const WORK_INDEXING_LINE = 'Still indexing, showing what is ready…';
/**
 * The words the bar shows once it has stopped asking about an answer that was not whole (it asked as often as it will, or a new ask
 * failed): what is listed is only what was ready, an empty list is NOT a finished search, and nothing is being retried any more.
 */
export const WORK_INCOMPLETE_LINE = 'Search is incomplete, results may be missing. Change the words to search again.';
/** How long the bar waits before it asks again about an answer that said it was not whole. */
export const WORK_SEARCH_RETRY_MS = 2_000;
/** How many times the bar asks again about one search before it lets the answer stand as it is. */
export const WORK_SEARCH_RETRIES = 5;

/**
 * The chips the bar draws for this source (S11), as today's palette drew them: which kind, and whether closed work is
 * among the answer. The first option of each is the resting one: everything, so a finished task is still findable.
 */
const KIND_FILTER: CommandBarFilter = {
  id: 'kind',
  label: 'Kind of work',
  options: [
    { id: 'all', label: 'All' },
    { id: 'card', label: 'Tasks' },
    { id: 'ask', label: 'Agenda' },
  ],
};
const STATE_FILTER: CommandBarFilter = {
  id: 'state',
  label: 'State of work',
  options: [
    { id: 'everything', label: 'Everything' },
    { id: 'open', label: 'Open' },
  ],
};

/**
 * The kinds of work this daemon can open: a Task opens in the Board and an ask in the Agenda, so a kind whose plugin is
 * off (or has no screen here) is neither offered as a chip nor searched for. Asked when the bar opens and builds the source.
 */
const openableKinds = (context: Pick<PluginCommandContext, 'daemon' | 'screenHref'>): readonly WorkKind[] => [
  ...(context.screenHref(context.daemon, 'board', 'card', { id: 'F0' }) === undefined ? [] : (['card'] as const)),
  ...(context.screenHref(context.daemon, 'agenda', 'agenda-ask', { ferret: 'f0', ask: 'A0' }) === undefined
    ? []
    : (['ask'] as const)),
];

/** The heading each kind is listed under. */
export const WORK_GROUPS = { card: 'Tasks', ask: 'Asks' } as const;

/** The names a row is drawn with, when the machine's Projects and Ferrets have given them (each absent until then). */
export interface WorkRowNames {
  /** Project id to project name (`conversation.work-project-names`). */
  readonly projects?: ReadonlyMap<string, string>;
  /** Ferret id to callsign (`conversation.ask-owners`). */
  readonly owners?: ReadonlyMap<string, string>;
}

/**
 * A name list the shell's one provider of `hook` gives, or `undefined`: no shell, no provider, two, one not allowed yet,
 * or a value without the shape (the hook is narrowed before it is read). The row then draws without those names.
 */
const nameListOf = (context: Pick<PluginCommandContext, 'appHook'>, hook: string): ConversationNameList | undefined => {
  let value: unknown;
  try {
    value = context.appHook?.(hook);
  } catch {
    return undefined;
  }
  return isConversationNameList(value) ? value : undefined;
};

/** Where Enter on a hit goes: the card's screen, or the ask in the Agenda. `undefined` when no plugin draws it. */
export const workHitHref = (hit: WorkHit, context: Pick<PluginCommandContext, 'daemon' | 'screenHref'>) =>
  hit.kind === 'card'
    ? context.screenHref(context.daemon, 'board', 'card', { id: hit.id })
    : context.screenHref(context.daemon, 'agenda', 'agenda-ask', { ferret: hit.ferret, ask: hit.id });

/**
 * One hit as a bar entry. The query it answered is among its keywords: the daemon already matched it in the body text,
 * which the bar's own ranking cannot see, so a hit found in a note is not ranked away.
 */
export const workHitEntry = (
  hit: WorkHit,
  query: string,
  context: Pick<PluginCommandContext, 'daemon' | 'screenHref' | 'navigate'>,
  names: WorkRowNames = {},
): CommandBarEntry | undefined => {
  const href = workHitHref(hit, context);
  if (href === undefined) return undefined;
  const reference = formatReference(
    hit.kind === 'card' ? { kind: 'task', id: hit.id } : { kind: 'attention', id: hit.id },
  );
  const matched = workHitDescription(hit);
  // The second line: the project a card is filed under ('Unfiled', its name, or nothing for a project whose name this
  // source does not have: an id no reader can use is never shown), and whose ask an ask is (its owner's callsign, or
  // nothing while the callsigns are not known).
  const project =
    hit.kind === 'card' ? workProjectLabel(hit.project, names.projects) : (names.owners?.get(hit.ferret) ?? '');
  const description = [hit.standing, matched].filter(part => part !== '').join(' · ');
  return {
    id: `work-${workHitKey(hit)}`,
    group: WORK_GROUPS[hit.kind],
    label: `${reference} ${hit.title}`,
    description,
    // The second line under the row (S11); empty draws nothing.
    ...(project === '' ? {} : { detail: project }),
    // Closed, dropped or addressed work is muted, not hidden: it answers "did we already do this?".
    ...(hit.state === 'open' ? {} : { muted: true }),
    keywords: [query.trim(), hit.id],
    run: () => context.navigate(href),
  };
};

/**
 * The bar's work-search source over one daemon. `port` and the timers are injectable so a suite drives it without a
 * daemon or a clock.
 */
export function workSearchCommandSource(
  context: PluginCommandContext,
  options: {
    readonly port?: WorkSearchPort;
    readonly debounceMs?: number;
    readonly schedule?: (run: () => void, delayMs: number) => () => void;
  } = {},
): {
  readonly filters: readonly CommandBarFilter[];
  readonly list: (query: string, filters: Readonly<Record<string, string>>) => CommandBarAnswer;
} {
  const port = options.port ?? workSearchPort(context.client);
  const kinds = openableKinds(context);
  // Both kinds: the Tasks/Agenda chip; one: no chip to choose by, and the search asks for that kind alone; none: no chips and no search.
  const filters = kinds.length === 0 ? [] : kinds.length === 1 ? [STATE_FILTER] : [KIND_FILTER, STATE_FILTER];
  const debounceMs = options.debounceMs ?? WORK_SEARCH_DEBOUNCE_MS;
  const schedule =
    options.schedule ??
    ((run: () => void, delayMs: number) => {
      const timer = setTimeout(run, delayMs);
      return () => clearTimeout(timer);
    });

  /** What the last search was asked: the words and the chips. */
  let asked: string | null = null;
  let cancel: (() => void) | undefined;
  /** The words and chips whose search failed: not pending any more. */
  let failed: string | null = null;
  let answer: {
    readonly key: string;
    readonly query: string;
    readonly response: WorkSearchResponse;
    /**
     * Whether the daemon said the answer was whole: `whole`; not whole and the bar is asking again: `retrying` (its rows are what was
     * ready); not whole and the bar is not asking any more (it asked as often as it will, or the new ask failed): `incomplete`.
     */
    readonly completeness: 'whole' | 'retrying' | 'incomplete';
  } | null = null;

  /** The name lists already listened to: each provider's list is one object per daemon, listened to once. */
  const listened = new Set<ConversationNameList>();
  /**
   * The names the one provider of `hook` has read so far, or `undefined` when there is none (no provider, a value of the
   * wrong shape, a throw). The first ask starts the provider's one read; when it lands the bar is asked to list again.
   */
  const namesOf = (hook: string): ReadonlyMap<string, string> | undefined => {
    const list = nameListOf(context, hook);
    if (list === undefined) return undefined;
    try {
      // Only a read still out is listened to: a settled list never speaks again, so a listener would be kept for
      // nothing, and this source is rebuilt on every reopen of the bar. Its value is read as it stands.
      if (!list.settled() && !listened.has(list)) {
        listened.add(list);
        // A list is read once, so it has one thing to say: it is told, and the bar is asked to list again.
        const stop = list.subscribe(() => {
          stop();
          context.changed();
        });
      }
      const names = list.names();
      return names instanceof Map ? names : undefined;
    } catch {
      return undefined;
    }
  };

  const ask = (
    query: string,
    kind: WorkKind | undefined,
    open: boolean,
    key: string,
    project: string | undefined,
    typed: string,
    attempt = 0,
  ): void => {
    cancel?.();
    const controller = new AbortController();
    const unschedule = schedule(
      () => {
        // "Everything" also lifts the daemon's 30-day window; "Open" has no closed work to window (today's palette).
        port
          .search(
            {
              q: query,
              ...(kind === undefined ? {} : { kind }),
              ...(project === undefined ? {} : { project }),
              open,
              all: !open,
              limit: WORK_SEARCH_LIMIT,
            },
            controller.signal,
          )
          .then(
            response => {
              if (controller.signal.aborted) return;
              // An index still being filled, or a search that ran out of time, is not a finished answer however few rows it holds: its
              // rows stay, the bar says so, and it asks again (a bounded number of times, and only while this search is the current one).
              const notWhole = response.building === true || response.partial === true;
              const retrying = notWhole && attempt < WORK_SEARCH_RETRIES;
              answer = {
                key,
                // What was TYPED, not what was searched: the rows carry it as a keyword so the bar's own ranking keeps them (`+ferretry`).
                query: typed,
                response,
                completeness: !notWhole ? 'whole' : retrying ? 'retrying' : 'incomplete',
              };
              context.changed();
              if (retrying) ask(query, kind, open, key, project, typed, attempt + 1);
            },
            () => {
              // A failed search keeps the last good answer on screen; the bar's own entries stand regardless. It is no
              // longer "searching", so the bar is asked to list again without that line. An answer that was not whole and
              // whose retry failed is not being retried any more: it stays on screen as incomplete.
              if (controller.signal.aborted) return;
              failed = key;
              if (answer?.key === key && answer.completeness === 'retrying')
                answer = { ...answer, completeness: 'incomplete' };
              context.changed();
            },
          );
      },
      attempt === 0 ? debounceMs : WORK_SEARCH_RETRY_MS,
    );
    cancel = () => {
      unschedule();
      controller.abort();
    };
  };

  return {
    filters,
    list: (query, chosen): CommandBarAnswer => {
      const trimmed = query.trim();
      if (kinds.length === 0 || trimmed.length < WORK_SEARCH_MIN_LENGTH) {
        cancel?.();
        cancel = undefined;
        asked = null;
        return { entries: [] };
      }
      const chosenKind = chosen.kind === 'card' || chosen.kind === 'ask' ? chosen.kind : undefined;
      const kind = kinds.length === 1 ? kinds[0] : chosenKind;
      // ONE known `+handle` among the words narrows the search to that project's cards and is not searched for as a word.
      const taken = takeProjectWord(trimmed, namesOf(CONVERSATION_WORK_PROJECT_HANDLES_HOOK));
      // `+ferretry` ALONE is not a search (the daemon's index is asked for words; browsing a project's cards is its own change):
      // the Projects source lists the project, and this says what to add.
      if (taken.project !== undefined && taken.words === '') {
        cancel?.();
        cancel = undefined;
        asked = null;
        return { entries: [], notice: `Add a word to search the tasks of +${taken.handle ?? ''}.` };
      }
      const open = chosen.state === 'open';
      const key = `${trimmed}\u0000${kind ?? ''}\u0000${open}\u0000${taken.project ?? ''}`;
      if (key !== asked) {
        asked = key;
        ask(taken.words, kind, open, key, taken.project, trimmed);
      }
      // Still out for these words and chips: say so; the rows of the last answer stay meanwhile. An answer that is not whole says so
      // BESIDE its rows (and an empty one is never a finished search): retrying says it is indexing, otherwise it says it is incomplete.
      const here = answer?.key === key ? answer : undefined;
      const pending = here === undefined && failed !== key ? { pending: WORK_PENDING_LINE } : {};
      const notice =
        here === undefined || here.completeness === 'whole'
          ? {}
          : { notice: here.completeness === 'retrying' ? WORK_INDEXING_LINE : WORK_INCOMPLETE_LINE };
      // The filter is on cards only; an agenda item is in no project, so it passes. Said beside the rows, never hidden.
      const narrowed =
        taken.handle === undefined || notice.notice !== undefined
          ? {}
          : { notice: `Tasks narrowed to +${taken.handle}; agenda items are not filtered by project.` };
      if (answer === null) return { entries: [], ...pending };
      const shown = answer;
      const listed = { card: 0, ask: 0 };
      // One kind alone shows all the daemon returned; while both are listed each is capped (today's palette).
      const capped = kind === undefined;
      // Only the lists a hit needs are asked for, so a search that finds no ask never reads the ferrets.
      const projects = shown.response.hits.some(hit => hit.kind === 'card')
        ? namesOf(CONVERSATION_WORK_PROJECT_NAMES_HOOK)
        : undefined;
      const owners = shown.response.hits.some(hit => hit.kind === 'ask')
        ? namesOf(CONVERSATION_ASK_OWNERS_HOOK)
        : undefined;
      const names: WorkRowNames = {
        ...(projects === undefined ? {} : { projects }),
        ...(owners === undefined ? {} : { owners }),
      };
      const entries = shown.response.hits.flatMap(hit => {
        if (capped && listed[hit.kind] >= MAX_WORK_ROWS_PER_KIND) return [];
        const entry = workHitEntry(hit, shown.query, context, names);
        if (entry === undefined) return [];
        listed[hit.kind] += 1;
        return [entry];
      });
      return { entries, ...pending, ...notice, ...narrowed };
    },
  };
}
