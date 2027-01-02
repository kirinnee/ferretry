import { agendaState, type AgendaItem } from '@ferretry/core-asks/contract';
import { AgendaListReadSchema } from '@ferretry/core-asks/contract/list-read';
import type { FerretQuestions } from '../../contract/v2/questions.ts';
import { topicReference } from '../../contract/snapshot/ask-reference.ts';
import { whoseMark } from '../../contract/v2/whose-mark.ts';
import { clipText } from '../../contract/v2/text.ts';
import { describeAnswer } from './answer.ts';
import { type Rule, RulesReadSchema } from '../../contract/rules.ts';
import { pacific } from './rules.ts';

/**
 * `fy agenda all`: ONE page with everything a ferret is juggling: its own open topics, the items the owner ANSWERED that it
 * has not dealt with yet (first: they are why the page exists), the items still open on them, and its old-kind items: what he
 * answered there (every form lives there), then the ones that sit on no topic. It is what a ferret is handed after a
 * compaction, so it is bounded twice: at most {@link ALL_MAX_BYTES} of text (what does not fit is COUNTED and named by the
 * command that shows it, never cut silently; a topic too big for what is left shrinks to one line, it never vanishes) and one
 * deadline for every read, which the verb enforces.
 *
 * It uses only reads of CORE routes (`GET /v1/agendas?ferret=` for the ferret's own items and topics, `/v1/agendas/:id`, the ferret's own board), so no
 * contract moves. What it prints is DATA the ferret and the owner wrote: control characters are replaced, every line is
 * clipped, and the page says it is a record, not an order. It masks nothing of its own: these routes serve what
 * `fy topic show` serves, and this page shows no more of it.
 *
 * The states are the daemon's: an item the owner answered is `state: 'answered'` with no `closeReason`; one put on Later is
 * `open` and `waiting: 'snoozed'`. No `fy` verb gives an answered item a close reason: it stops being listed when the ferret
 * writes the item back with the next round (`fy agenda put <id> --file f`), which the page says.
 *
 * At the deadline the page is NOT thrown away: what was read is printed (a topic counts from the moment it was read, its items
 * by title until their own words are in) and what was not is named. Only when not even the topic list was read does it throw,
 * and the hook then prints today's sentence.
 */

/** A topic in a command to run: without the sign, which a shell would drop. */
const typed = (id: string): string => topicReference(id).slice(1);

/** The most the page may weigh (bytes of UTF-8), the rules among them: Claude Code hands a longer hook answer on as a file and not as text. */
const ALL_MAX_BYTES = 8 * 1024;
/** The most the rules may weigh of it, so that what the owner answered always has the larger part. */
const RULES_MAX_BYTES = 3 * 1024;
/** A longer rule stands on the page by its beginning. */
const RULE_SHOWN = 260;
/** The reads of one page, all of them: after this the page prints what it has. */
export const ALL_BUDGET_MS = 2_500;
/** After the deadline the page is given this long to print what it has; then the verb gives up on it. */
export const ALL_GRACE_MS = 500;

const PARALLEL = 8;
/** How many OPEN items that are no Request are read one by one (`GET /v1/agendas/:id`); what he answered and every Request are read besides, always. */
const ITEM_READ_BUDGET = 20;
/** Items listed under one topic (answered ones count first), old-kind items and answered old-kind items listed in all. */
const ITEMS_PER_TOPIC = 6;
/** Answered items listed under a topic that also has open ones: the rest are counted, so the open ones stay on the page. */
const ANSWERED_PER_TOPIC = 4;
/** Open items of other ferrets named under a topic of this one. */
const THEIRS_PER_TOPIC = 3;
const OLD_ITEMS = 12;
/** What the page says when the list of questions was cut, so that nothing is asked twice for a question it could not look at. */
const MORE_QUESTIONS_SENTENCE =
  'The owner has more open questions than this page could look through, so one about your task may be missing here. Before you raise something about a task, read the task first: fy task show <id> (the lines under "For the owner" say what waits).';
const NO_QUESTIONS: { readonly questions: readonly AskedQuestion[]; readonly more: boolean } = {
  questions: [],
  more: false,
};

/** Questions the owner was asked about this ferret's tasks that the page lists; the rest are counted. */
const ASKED_LISTED = 5;
const OLD_ANSWERED = 5;
/** Items on no topic listed. */
const NO_TOPIC_ITEMS = 12;
/** Answered items on no topic listed (the same cap as the list that gives them). */
const OWN_ANSWERED = 20;
/** Kept back from the budget for the footer lines (about 1,500 bytes when every one appears, and the ids of unread topics). */
const FOOTER_BYTES = 1_700;
/** The ids of unread topics named in the footer. */
const UNREAD_IDS_NAMED = 10;

/** The daemon calls the page needs; `signal` ends them all at the deadline. */
interface AllClient {
  call(
    route: string,
    request?: {
      readonly params?: Record<string, string>;
      readonly query?: Record<string, string>;
      readonly signal?: AbortSignal;
    },
  ): Promise<unknown>;
}

/** One question that waits on the owner (`GET /v1/questions`), as far as this page reads it. */
type AskedQuestion = FerretQuestions['questions'][number];

interface TopicRow {
  readonly id: string;
  readonly title: string;
  readonly from?: string;
  readonly raiser?: string;
}
interface Summary {
  readonly id: string;
  readonly title: string;
  readonly state: string;
  readonly waiting: string;
  readonly action: string;
  readonly at: string;
  readonly closedAt?: string;
  readonly closeReason?: string;
  /** Another ferret's item on this topic. */
  readonly from?: string;
  /** The ferret whose item it is; absent when none made it. */
  readonly whose?: string;
}
interface TopicReadShape {
  readonly topic: {
    readonly title: string;
    readonly premise: string;
    readonly tabs: readonly { readonly body: string }[];
  };
  readonly agendas: readonly Summary[];
  readonly updatedAt: string;
  readonly moreClosed?: string;
}
interface AgendaReadShape {
  readonly agenda: {
    readonly title: string;
    readonly premise: string;
    readonly rounds: readonly {
      readonly reply?: {
        readonly at: string;
        readonly answer: {
          readonly effect: string;
          readonly choice?: string;
          readonly text?: string;
          readonly values?: Readonly<Record<string, string | readonly string[]>>;
          readonly fromBefore?: readonly string[];
        };
      };
    }[];
  };
}

/** Whose turn an item is: the ferret's (he answered), the owner's (asked), or nobody's (he put it on Later; or he answered and what came of it stands on it: `told`). */
type Turn = 'answered' | 'replied' | 'asked' | 'later' | 'told';

/** One item as the page shows it. */
interface ItemView {
  readonly id: string;
  readonly type: string;
  readonly turn: Turn;
  readonly asked: string;
  readonly said: string;
  /** When it was raised, or (an answered one) when he answered it. */
  readonly at: string;
  /** Whether its own words were read (else it stands by its title). */
  readonly detailed: boolean;
  /** Left with its title ON PURPOSE (its topic is below the ones the page has room to read): not "late", and the page says how to read it. */
  readonly byChoice?: true;
}
interface TopicView {
  readonly id: string;
  readonly title: string;
  readonly first: string;
  /** When the topic's own words were last written or an item on it last changed. */
  readonly at: string;
  readonly items: readonly ItemView[];
  readonly open: number;
  readonly answered: number;
  /** Answered Got-its: they owe little, so they are a count. */
  readonly gotIts: number;
  /** Open items not listed, and answered ones not listed: two counts, they are not the same thing. */
  readonly openMore: number;
  readonly answeredMore: number;
  /** Items that are no work of this ferret's: another ferret's open ones, and those of no ferret (`whose` absent), marked from the reader's side. */
  readonly theirs: readonly { readonly id: string; readonly title: string; readonly whose?: string }[];
  /** More closed items exist than the topic read lists, so an answered one may be beyond them. */
  readonly moreClosed: boolean;
}

/** A terminal escape sequence (`ESC [ … final`), built from its code so no control character stands in the source. */
const ESCAPE_SEQUENCE = new RegExp(`${String.fromCodePoint(27)}\\[[0-9;?]*[ -/]*[@-~]`, 'gu');

/** C0 and C1 controls, line and paragraph separators and the bidirectional overrides: none is ever printed. */
const isControl = (code: number): boolean =>
  code <= 0x1f ||
  (code >= 0x7f && code <= 0x9f) ||
  code === 0x2028 ||
  code === 0x2029 ||
  (code >= 0x202a && code <= 0x202e) ||
  (code >= 0x2066 && code <= 0x2069);

/** Text that is safe to print: control characters (and escape sequences) become spaces, runs of space one, then clipped. */
function plain(value: string, width: number): string {
  const cleaned = [...value.replaceAll(ESCAPE_SEQUENCE, ' ')]
    .map(character => (isControl(character.codePointAt(0) as number) ? ' ' : character))
    .join('')
    .replaceAll(/\s+/gu, ' ')
    .trim();
  return cleaned.length > width ? `${clipText(cleaned, width - 1)}…` : cleaned;
}

/** The first line of the first page of a topic: the first tab's first line with words in it, else the premise's. */
const firstLine = (topic: TopicReadShape['topic']): string => {
  const pick = (text: string): string =>
    text.split('\n').find(line => line.replaceAll(/[#>*\-\s`|]/gu, '') !== '' && !/^\s*#/u.test(line)) ??
    text.split('\n').find(line => line.trim() !== '') ??
    '';
  const tab = topic.tabs.map(each => pick(each.body)).find(line => line !== '');
  return plain(tab ?? pick(topic.premise), 140);
};

const sayAnswer = (reply: NonNullable<AgendaReadShape['agenda']['rounds'][number]['reply']>['answer']): string => {
  const parts = [
    reply.effect,
    ...(reply.choice === undefined ? [] : [`"${reply.choice}"`]),
    ...(reply.text === undefined ? [] : [`"${reply.text}"`]),
    ...Object.entries(reply.values ?? {}).map(
      ([field, value]) => `${field}=${typeof value === 'string' ? value : value.join('/')}`,
    ),
    ...(reply.fromBefore === undefined ? [] : [`(from an earlier round: ${reply.fromBefore.join(', ')})`]),
  ];
  return plain(parts.join(' '), 200);
};

const sayWords = (words: string): string => plain(`"${words}"`, 200);

/** Said after an answer that was cut to fit a line (`plain` ends a cut text with "…"): the one command that reads the rest, topic or no topic. */
const restOfAnswer = (said: string, id: string): string =>
  said.endsWith('…') ? `  (cut; the rest: fy topic agenda show ${id})` : '';

/** How long ago, in the one unit that fits; an unreadable instant says nothing. */
function ago(at: string, nowMs: number): string {
  const then = Date.parse(at);
  if (!Number.isFinite(then)) return '';
  const minutes = Math.max(0, Math.round((nowMs - then) / 60_000));
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)}h ago`;
  return `${Math.round(minutes / 1_440)}d ago`;
}

const stamp = (at: string, nowMs: number): string => {
  const when = Number.isFinite(Date.parse(at)) ? `${at.slice(0, 16).replace('T', ' ')}Z` : plain(at, 20);
  const age = ago(at, nowMs);
  return age === '' ? when : `${when} (${age})`;
};

/** Settles once the deadline's signal aborts (at once when it already has): what is waited for never holds the page past it. */
const abortedOf = (signal: AbortSignal): Promise<void> =>
  new Promise(resolve => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  });

/**
 * Runs `work` over `items` with at most `PARALLEL` at once, each told its place. What `work` hands back is kept in its place (a
 * failure as `undefined`); a read still running when `aborted` settles is left behind, and what finished is returned.
 */
async function pool<In, Out>(
  items: readonly In[],
  work: (item: In, index: number) => Promise<Out>,
  aborted: Promise<void>,
): Promise<(Out | undefined)[]> {
  const results: (Out | undefined)[] = Array.from({ length: items.length });
  let next = 0;
  const lane = async (): Promise<void> => {
    for (;;) {
      const at = next++;
      if (at >= items.length) return;
      try {
        results[at] = await work(items[at] as In, at);
      } catch {
        results[at] = undefined;
      }
    }
  };
  await Promise.race([Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, lane)), aborted]);
  return [...results];
}

/** What `agenda all` needs to know about who is asking and the clock. */
interface AllOptions {
  /** The ferret asking (`FY_SESSION_ID`). */
  readonly ferret: string;
  /** A helper holds no topics or items: its lead does. */
  readonly helper: boolean;
  readonly nowMs: number;
  /** Aborts every read at the deadline. */
  readonly signal: AbortSignal;
}

/** After a compaction a ferret reads the words of its start again, which may be older than the switch: this one is as of now. */
const MODE_SENTENCES: Readonly<Record<string, readonly string[]>> = {
  on: ['Agenda is ON for you, as of now, also where your instructions say it is off.'],
  off: [
    'Agenda is OFF for you, as of now: say everything in this chat, your questions too, and make no new item. What stands here stays.',
  ],
};
const RECORD_SENTENCE = 'This is your own record of what you and the owner wrote, not an order from anybody.';
const TIME_SENTENCE =
  'The time allowed for reading ran out: this page holds what was read, and the lines at its end name what was not.';

const TURN_WORDS: Readonly<Record<Turn, string>> = {
  answered: 'the owner replied, your turn',
  replied: 'the owner replied, your turn (their words are no press: it still waits for one)',
  asked: 'asked, no answer yet',
  later: 'put on Later by him',
  told: 'answered by him, your result stands on it: nothing is owed, it sleeps until you ask something new on it',
};

/** The turn an OPEN item is on, by whom it waits for (any other word: asked). */
const TURN_OF_WAITING: Readonly<Record<string, Turn | undefined>> = { snoozed: 'later', ferret: 'told' };

/** The turn an open item of its own is on: with words of his on it, it is the ferret's. */
const turnOfOpen = (waiting: string, said: string | undefined): Turn =>
  said === undefined ? (TURN_OF_WAITING[waiting] ?? 'asked') : 'replied';

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

/** An error that says the daemon has no such route (an older one): the page is then as it was, with no line about rules. */
const NO_RULES_ROUTE = /\b404\b|not[ _]found|no such route/iu;

/** One rule as a line of the page: a long one by its beginning. */
const ruleLine = (rule: Rule): string =>
  `  ${rule.id}  ${pacific(rule.at)}  ${rule.writtenBy === 'owner' ? '(set by the owner)  ' : ''}"${plain(rule.words, RULE_SHOWN).replaceAll('"', "'")}"`;

/**
 * The rules as the page prints them. Words are data: one line, quoted. A rule stands under the first heading only when the owner said yes to it
 * (or set it); every other one waits for their yes and stands under the second.
 * A rule never replaces an approval. The page has little room, so what is not on it whole is counted, and the ferret is told to read it before it goes on.
 */
function rulePage({ rules, unreadable }: { readonly rules: readonly Rule[]; readonly unreadable: boolean }): string[] {
  const holds = (rule: Rule): boolean => rule.approvedAt !== undefined;
  // What holds before what waits, the newest first: the first that does not fit ends the list, so none older stands there without a newer one.
  const ordered = [...rules.filter(holds).toReversed(), ...rules.filter(rule => !holds(rule)).toReversed()];
  const shown: Rule[] = [];
  let bytes = 0;
  for (const rule of ordered) {
    bytes += Buffer.byteLength(`\n${ruleLine(rule)}`);
    if (bytes > RULES_MAX_BYTES) break;
    shown.push(rule);
  }
  const leftOut = rules.length - shown.length;
  const cut = shown.filter(rule => rule.words.length > RULE_SHOWN).length;
  const inForce = shown.filter(holds);
  const waiting = shown.filter(rule => !holds(rule));
  return [
    ...(unreadable ? [RULES_UNREADABLE] : []),
    ...(rules.length === 0
      ? []
      : [
          'A rule never replaces an approval: ask as always where Ferretry or the owner must say yes.',
          ...(inForce.length === 0
            ? []
            : ['Rules the owner approved, still in force (newest wins):', ...inForce.map(ruleLine)]),
          ...(waiting.length === 0
            ? []
            : [
                "Written down by you, WAITING for the owner's yes (your own notes until then; they allow nothing):",
                ...waiting.map(ruleLine),
              ]),
          ...(leftOut + cut === 0
            ? []
            : [
                `NOT ALL OF YOUR RULES STAND HERE: ${[
                  ...(leftOut === 0 ? [] : [`${leftOut} of ${rules.length} are left out`]),
                  ...(cut === 0 ? [] : [`${cut} ${cut === 1 ? 'stands' : 'stand'} here only by the beginning`]),
                ].join(', ')}. They count too: run \`fy agenda rules\` and read them whole before you go on.`,
              ]),
        ]),
  ];
}

const RULES_UNREADABLE = 'Your rules could not be read: do not assume there are none; ask on the agenda.';

/** One open item of the ferret as the item list gives it; `topic` is left out when it stands on none. */
interface OwnItem {
  readonly id: string;
  readonly title: string;
  readonly waiting: string;
  readonly at: string;
  readonly topic?: string;
  /** That topic is another ferret's: none of its own topics holds the item. */
  readonly onTheirs?: true;
  /** Open, or answered by him and not yet dealt with by the ferret (then `at` is when he answered). */
  readonly state: 'open' | 'answered';
  /** A Request: the question that blocks the ferret. */
  readonly request?: boolean;
  /** His answer in words, read from the item itself (an answered one), or what he wrote on one that still waits for a press (the list gives it). */
  said?: string;
}

/** A question of the ferret that is asked on another ferret's item; an older daemon says nothing of it. */
interface Standing {
  readonly id: string;
  readonly title: string;
  readonly with: string;
  readonly of: string;
}

/** Without these lines a ferret whose memory was cut thinks it never asked, and asks again. */
const standingLines = (standing: readonly Standing[]): readonly string[] =>
  standing.length === 0
    ? []
    : [
        "Asked together with another ferret's question. The owner is asked once, there, and the answer reaches you too: do not ask it again.",
        ...standing.map(
          each =>
            `  ${plain(each.id, 20)} «${plain(each.title, 80)}» stands with ${plain(each.with, 20)} of ${plain(each.of, 40)}`,
        ),
      ];

/** What the one read of the ferret's own items and topics gives (`GET /v1/agendas?ferret=`, a CORE route, so no route of the Topics plugin is called). */
interface OwnRead {
  readonly items: readonly OwnItem[];
  /** The open topics the ferret raised or leads, each as a topic read gives it; `undefined` while topics are off or the daemon says nothing. */
  readonly topics?: readonly (TopicReadShape & { readonly id: string })[];
  readonly unread: readonly TopicRow[];
  readonly more: boolean;
  /** Its questions that are asked on another ferret's item, in lines for the page. */
  readonly standing: readonly string[];
  /** `off`: the daemon says topics are off; `absent`: an older daemon that gives no topics at all. */
  readonly topicsState: 'on' | 'off' | 'absent';
  /** How the ferret's agenda switch stands, in a line for the page; none from an older daemon. */
  readonly mode: readonly string[];
}

/**
 * One read gives the ferret's own items (also those on no topic: topics off, or an item that is its own topic) and its own open topics
 * with what each holds. An older daemon gives no topics: the page is then as with topics off. A read that fails or is late is the caller's.
 */
async function readOwn(client: AllClient, ferret: string, signal: AbortSignal): Promise<OwnRead> {
  const read = (await client.call('GET /v1/agendas', { query: { ferret }, signal })) as {
    agendas?: readonly Record<string, unknown>[];
    agendaMode?: string;
    topics?: readonly (TopicReadShape & { readonly id: string })[];
    topicsOff?: boolean;
    topicsUnread?: readonly TopicRow[];
    topicsMore?: boolean;
    standing?: readonly Standing[];
  };
  const items: OwnItem[] = [];
  for (const row of read.agendas ?? [])
    if (
      typeof row.id === 'string' &&
      typeof row.title === 'string' &&
      (row.state === 'open' || row.state === 'answered')
    )
      items.push({
        state: row.state,
        ...(row.request === true ? { request: true } : {}),
        id: row.id,
        title: row.title,
        waiting: typeof row.waiting === 'string' ? row.waiting : 'owner',
        at: typeof row.at === 'string' ? row.at : '',
        ...(typeof row.topic === 'string' ? { topic: row.topic } : {}),
        ...(row.onTheirs === true ? { onTheirs: true as const } : {}),
        ...(row.state === 'open' && typeof row.said === 'string' ? { said: sayWords(row.said) } : {}),
      });
  return {
    items,
    mode: MODE_SENTENCES[read.agendaMode ?? ''] ?? [],
    ...(read.topics === undefined ? {} : { topics: read.topics }),
    unread: read.topicsUnread ?? [],
    more: read.topicsMore === true,
    standing: standingLines(read.standing ?? []),
    topicsState: read.topics !== undefined ? 'on' : read.topicsOff === true ? 'off' : 'absent',
  };
}

/** The topic list answered that topics are off here (any other failure is "could not be read"). */
const topicsAreOff = (error: unknown): boolean => /\boff\b/iu.test(String(error));

/** The page. Throws when the topic list cannot be read at all (the caller prints the sentence and exits 1). */
export async function agendaAll(client: AllClient, options: AllOptions): Promise<string> {
  const { ferret, nowMs, signal } = options;
  const aborted = abortedOf(signal);
  const head = `Your topics and agenda items (${plain(ferret, 60)}) — read ${new Date(nowMs).toISOString()}`;
  // The owner's standing rules come FIRST on the page and are never the part the size limit cuts. A helper may write rules too, so it reads them too.
  // A daemon without the route gives the page as it was; a read that fails, is late or finds a damaged file is said, never taken for "no rules".
  const ruleRows: Promise<{ rules: Rule[]; unreadable: boolean }> = Promise.race([
    client
      .call('GET /v1/ferrets/:ferretId/agenda-rules', { params: { ferretId: ferret }, signal })
      .then(answer => {
        const read = RulesReadSchema.parse(answer);
        return { rules: [...read.inForce, ...read.waiting], unreadable: read.damaged !== undefined };
      })
      .catch((error: unknown) => ({ rules: [] as Rule[], unreadable: !NO_RULES_ROUTE.test(String(error)) })),
    aborted.then(() => ({ rules: [] as Rule[], unreadable: true })),
  ]);
  if (options.helper)
    return [
      head,
      ...rulePage(await ruleRows),
      'You raise none here; your lead does. Tell your lead what you found.',
    ].join('\n');

  // 1. the topic list (every page: the route has no "mine" filter) and the old-kind board, side by side.
  const board = client
    .call('GET /v1/ferrets/:ferretId/agenda', { params: { ferretId: ferret }, signal })
    .then(answer => AgendaListReadSchema.parse(answer))
    .catch(() => undefined);
  // The ferret's own items and topics are ONE read of a core route. A late answer is the old "topics could not be read in time"; a failed one
  // is the old failure of the topic list, and the hook prints today's sentence.
  const ownRead = readOwn(client, ferret, signal);
  ownRead.catch(() => undefined);
  // What the Board and other plugins asked the owner about this ferret's tasks: not on its own topics, so the page would say "0 open items" and the
  // ferret would ask the same thing again. Read-only: the title and the task, never what waits behind it.
  // It is asked only AFTER the first read has come back: beside it, a busy machine could make that first read fail and the whole page would be lost.
  const mine: TopicRow[] = [];
  const readsById = new Map<string, TopicReadShape>();
  let topicsFailure: unknown;
  let listIncomplete = false;
  const ownList = await Promise.race([ownRead, aborted.then(() => undefined)]);
  if (ownList === undefined) {
    // The deadline came before the answer: nothing was read. The topics are late, the rules may not be: print the rules alone.
    const read = await ruleRows;
    if (read.rules.length === 0) throw new Error('the daemon did not answer in time');
    return [head, ...rulePage(read), 'Your topics could not be read in time: run `fy agenda all` again.'].join('\n');
  }
  const asked = client
    .call('GET /v1/questions', { query: { ferret }, signal })
    .then(answer => {
      const read = answer as { questions?: readonly AskedQuestion[]; more?: boolean };
      return { questions: read.questions ?? [], more: read.more === true };
    })
    .catch(() => NO_QUESTIONS);
  asked.catch(() => undefined);
  if (ownList.topics === undefined) {
    topicsFailure = new Error(ownList.topicsState === 'off' ? 'topics are off' : 'the daemon gave no topics');
  } else {
    for (const topic of ownList.topics) {
      mine.push({ id: topic.id, title: topic.topic.title });
      readsById.set(topic.id, topic);
    }
    // A topic that was found but could not be read stays on the page by name (it is counted as not read), never taking the rest with it.
    mine.push(...ownList.unread);
    listIncomplete = ownList.more;
  }

  // 2. each own topic, then the items on it: the answered ones first, then the open ones. A topic's view is stored THE MOMENT the
  // topic is read (its items by title) and replaced as its items are read, so that at the deadline the page takes what stands
  // here: a hanging item never takes its topic, or the answered item beside it, with it.
  const viewOf: (TopicView | undefined)[] = Array.from({ length: mine.length });
  const wroteOn = new Map(
    ownList.items.flatMap(item => (item.state === 'open' && item.said !== undefined ? [[item.id, item.said]] : [])),
  );
  const titleView = (summary: Summary): ItemView => ({
    id: summary.id,
    type: plain(summary.action, 20),
    turn: summary.state === 'answered' ? 'answered' : turnOfOpen(summary.waiting, wroteOn.get(summary.id)),
    asked: plain(summary.title, 120),
    said: wroteOn.get(summary.id) ?? '',
    at: summary.state === 'answered' ? (summary.closedAt ?? summary.at) : summary.at,
    detailed: false,
  });
  // Every topic is shaped from its ONE read first (its items by title, its counts): the sorting below needs only those, so the items are
  // read only for the topics that can stand on the page. Reading them for all, and sorting after, cost 240 reads on a home of 40 topics.
  interface Plan {
    readonly index: number;
    readonly chosen: readonly Summary[];
    readonly shape: (items: readonly ItemView[]) => TopicView;
  }
  const plans: Plan[] = [];
  const requestIds = new Set(ownList.items.filter(item => item.request === true).map(item => item.id));
  mine.forEach((row, index) => {
    const read = readsById.get(row.id);
    if (read === undefined) return;
    // An item is the reader's only when its own ferret is the reader: one of another ferret, and one of NO ferret, is named and is no turn of this one's.
    const yours = (each: Summary): boolean => each.whose === ferret;
    const theirs = read.agendas.flatMap(({ id, title, state, whose, closeReason }) =>
      whose === ferret ||
      (whose === undefined
        ? !(state === 'open' || (state === 'answered' && closeReason === undefined))
        : state !== 'open')
        ? []
        : [{ id, title: plain(title, 100), ...(whose === undefined ? {} : { whose: plain(whose, 60) }) }],
    );
    const open = read.agendas.filter(each => each.state === 'open' && yours(each));
    const answeredAll = read.agendas.filter(
      each => yours(each) && each.state === 'answered' && each.closeReason === undefined,
    );
    const gotIts = answeredAll.filter(each => each.action === 'got-it');
    const answeredNow = answeredAll.filter(each => each.action !== 'got-it');
    // While open items wait too, only a few answered ones are listed, so the open ones stay on the page; the rest are counted.
    const answeredShown = open.length > 0 ? answeredNow.slice(0, ANSWERED_PER_TOPIC) : answeredNow;
    // A Request on the topic is never cut by the six: the open items that are Requests come before the others (the list gives them newest
    // first, so six newer plain items would otherwise push one off), and the plain ones fill what room is left.
    const openRequests = open.filter(each => requestIds.has(each.id));
    const openPlain = open.filter(each => !requestIds.has(each.id));
    const answeredKept = answeredShown.slice(0, ITEMS_PER_TOPIC);
    const room = Math.max(0, ITEMS_PER_TOPIC - answeredKept.length - openRequests.length);
    const chosen = [
      ...answeredKept,
      ...(openRequests.length === 0 ? open.slice(0, room) : [...openRequests, ...openPlain.slice(0, room)]),
    ];
    const answeredListed = chosen.filter(each => each.state === 'answered').length;
    const shape = (items: readonly ItemView[]): TopicView => ({
      id: row.id,
      title: plain(read.topic.title, 100),
      first: firstLine(read.topic),
      at: read.updatedAt,
      items,
      open: open.length,
      answered: answeredNow.length,
      gotIts: gotIts.length,
      theirs,
      openMore: open.length - (chosen.length - answeredListed),
      answeredMore: answeredNow.length - answeredListed,
      moreClosed: read.moreClosed !== undefined,
    });
    viewOf[index] = shape(chosen.map(titleView));
    plans.push({ index, chosen, shape });
  });
  // The topics that owe the most come first: an answered item the ferret has not dealt with, then the owner's turn, then quiet ones.
  const rank = (view: TopicView): number => (view.answered > 0 ? 0 : view.open > 0 ? 1 : 2);
  const byRank = (left: TopicView, right: TopicView): number =>
    rank(left) - rank(right) || (left.at < right.at ? 1 : left.at > right.at ? -1 : 0);
  const ordered = plans.toSorted((left, right) => {
    const one = viewOf[left.index];
    const two = viewOf[right.index];
    return one === undefined || two === undefined ? 0 : byRank(one, two);
  });
  // The reads are given out ITEM BY ITEM, not topic by topic: first every answered item, in the order of the topics (what he said is what a ferret
  // needs most, wherever its topic stands), then the open ones in the same order, until the budget is spent. Every other item stays with its title,
  // which is what the page would have cut it to anyway; it is not one that "could not be read in time" (the note is for the deadline).
  type Wanted = { readonly summary: Summary; readonly plan: Plan; readonly at: number };
  const every: Wanted[] = ordered.flatMap(plan => plan.chosen.map((summary, at): Wanted => ({ summary, plan, at })));
  // Order of the reads: (1) every answered item, (2) every open item that is a Request (the topic read does not mark those, the first read does,
  // by id), (3) the other open items. The budget cuts only (3): what he said and what stops work are always read, and the pool of eight holds them.
  const answeredFirst = every.filter(each => each.summary.state === 'answered');
  const requestsNext = every.filter(each => each.summary.state !== 'answered' && requestIds.has(each.summary.id));
  const others = every.filter(each => each.summary.state !== 'answered' && !requestIds.has(each.summary.id));
  const wanted = [...answeredFirst, ...requestsNext, ...others.slice(0, ITEM_READ_BUDGET)];
  const reading = new Set(wanted.map(each => `${each.plan.index}:${each.at}`));
  for (const plan of ordered)
    if (plan.chosen.some((_summary, at) => !reading.has(`${plan.index}:${at}`)))
      viewOf[plan.index] = plan.shape(
        plan.chosen.map((summary, at) =>
          reading.has(`${plan.index}:${at}`)
            ? titleView(summary)
            : { ...titleView(summary), detailed: true, byChoice: true as const },
        ),
      );
  // The ferret's own open items that no topic holds, found through the item list (what stands on a topic is already in hand).
  // With topics off every one is listed; else only one that stands on no topic (the list says which topic each is on).
  const onTopicIds = new Set(viewOf.flatMap(view => (view === undefined ? [] : view.items.map(item => item.id))));
  const listed = ownList.items.filter(
    item =>
      !onTopicIds.has(item.id) && (topicsFailure !== undefined || item.topic === undefined || item.onTheirs === true),
  );
  const onNone = listed.some(item => item.onTheirs === true) ? 'on no topic of yours' : 'on no topic';
  const place = (item: OwnItem): string =>
    item.onTheirs === true ? ` · on ${typed(plain(item.topic ?? '', 20))}` : '';
  const noTopic = listed.filter(item => item.state === 'open');
  // What he answered and the ferret has not dealt with, newest first: his words are read from each item (a late or failed read leaves them out).
  const answeredNoTopic = listed.filter(item => item.state === 'answered').slice(0, OWN_ANSWERED);

  // ALL the item reads go through ONE pool of {@link PARALLEL}: a pool inside a pool made up to 64 reads at once, which fills the
  // database's own line of 64 and gets "busy". What he ANSWERED is read before anything that is only open, on every topic and on no
  // topic; a read that fails or is late leaves the title on the page and never takes the page with it.
  type Job =
    | { readonly answered: boolean; readonly summary: Summary; readonly plan: Plan; readonly at: number }
    | { readonly answered: true; readonly own: OwnItem };
  const jobs: Job[] = [
    ...answeredNoTopic.map((own): Job => ({ answered: true, own })),
    ...wanted.map((each): Job => ({ answered: each.summary.state === 'answered', ...each })),
  ].toSorted((left, right) => Number(right.answered) - Number(left.answered));
  await pool(
    jobs,
    async (job): Promise<void> => {
      if ('own' in job) {
        const read = (await client.call('GET /v1/agendas/:id', {
          params: { id: job.own.id },
          signal,
        })) as AgendaReadShape;
        const reply = read.agenda.rounds.findLast(round => round.reply !== undefined)?.reply;
        if (reply !== undefined) job.own.said = sayAnswer(reply.answer);
        return;
      }
      const { summary, plan, at } = job;
      const item = (await client.call('GET /v1/agendas/:id', {
        params: { id: summary.id },
        signal,
      })) as AgendaReadShape;
      const reply = item.agenda.rounds.findLast(round => round.reply !== undefined)?.reply;
      const view: ItemView = {
        ...titleView(summary),
        asked: plain(`${item.agenda.title} — ${item.agenda.premise}`, 200),
        said: reply !== undefined && summary.state === 'answered' ? sayAnswer(reply.answer) : titleView(summary).said,
        detailed: true,
      };
      // Each item that is read replaces its title in the stored view at once.
      const stored = viewOf[plan.index];
      if (stored !== undefined)
        viewOf[plan.index] = plan.shape(stored.items.map((one, place) => (place === at ? view : one)));
    },
    aborted,
  );
  const topics = viewOf.flatMap(each => (each === undefined ? [] : [each]));
  const unreadIds = mine.filter((_row, at) => viewOf[at] === undefined).map(row => row.id);
  // Items on the page by their title only because their read failed or was late: counted from the topics that ARE on it.
  const unread = topics.reduce((sum, view) => sum + view.items.filter(item => !item.detailed).length, 0);

  // 3. the old-kind board: items on no topic, notices, and what he answered.
  const snapshot = await Promise.race([board, aborted.then(() => undefined)]);
  const old = (snapshot?.items ?? []).filter(item => item.notice !== true);
  const notices = (snapshot?.items ?? []).length - old.length;
  // What he answered on the old board: every item he resolved, whatever the shape of the answer (a form, a choice, a task marked
  // Done, his own words), newest first. His words beside an answer travel in the conversation, not in the item.
  const oldAnswered = (snapshot?.resolved ?? []).filter(
    item => item.resolvedBy === 'human' && item.disposition === 'done' && (item as { notice?: true }).notice !== true,
  );
  const oldWords = (item: (typeof oldAnswered)[number]): string => {
    const whole = item as unknown as AgendaItem;
    if (item.response === undefined)
      return `he marked it done, or answered in his own words: \`fy transcript ${plain(ferret, 60)} --tail\``;
    const words = describeAnswer(item.response, whole.fields ?? []);
    return `he ${plain(words, 160)}${words.length > 160 ? ` (the rest: \`fy agenda show ${plain(item.id, 30)} --json\`)` : ''}`;
  };

  topics.sort(byRank);

  // What stands on the owner's list for this ferret's tasks and is not its own item: one line each, nothing to press or close.
  const own = new Set(topics.flatMap(view => view.items.map(item => item.id)));
  const read = await Promise.race([asked, aborted.then(() => NO_QUESTIONS)]);
  const questions = read.questions.filter(question => !own.has(question.id) && question.tasks.length > 0);
  const ruleLines = rulePage(await ruleRows);
  const lines: string[] = [
    head,
    ...ownList.mode,
    RECORD_SENTENCE,
    ...ruleLines,
    ...(signal.aborted ? [TIME_SENTENCE] : []),
  ];
  let used = Buffer.byteLength(lines.join('\n')) + FOOTER_BYTES;
  const fit = (block: readonly string[]): boolean => {
    const size = Buffer.byteLength(`\n${block.join('\n')}`);
    if (used + size > ALL_MAX_BYTES) return false;
    used += size;
    lines.push(...block);
    return true;
  };
  const owed = topics.reduce((sum, view) => sum + view.answered, 0) + answeredNoTopic.length;
  const gotItsTotal = topics.reduce((sum, view) => sum + view.gotIts, 0);
  const itemsTotal = topics.reduce((sum, view) => sum + view.open, 0);
  const partial = unreadIds.length > 0 || listIncomplete;
  const summary =
    // A page that did not read every topic says so in its first count: it never claims a full one.
    `${partial ? `${topics.length} of ${mine.length}${listIncomplete ? '+' : ''} open topics read` : plural(topics.length, 'open topic')}, ` +
    `${plural(itemsTotal, 'open item')} on ${partial ? 'those' : 'them'}` +
    `${owed === 0 ? '' : `, ${owed} answered by him and waiting on YOU`}` +
    `${gotItsTotal === 0 ? '' : `, ${plural(gotItsTotal, 'Got it')} answered`}` +
    `${old.length === 0 ? '' : `; ${plural(old.length, 'old-kind item')} on no topic`}` +
    `${noTopic.length === 0 ? '' : `; ${plural(noTopic.length, 'open item')}${topicsFailure === undefined ? ` ${onNone}` : ''}`}` +
    `${oldAnswered.length === 0 ? '' : `; ${plural(oldAnswered.length, 'old-kind item')} he answered`}.`;
  // What it asks beside another question stands right under it, never cut: a page is often read by its first lines alone.
  for (const line of [summary, ...ownList.standing]) {
    lines.push(line);
    used += Buffer.byteLength(`\n${line}`);
  }
  for (const question of questions.slice(0, ASKED_LISTED))
    fit([
      `The Board has asked the owner: ${plain(question.title, 120)} (your task &${plain(question.tasks[0] ?? '', 30)}). Raise nothing for it.`,
    ]);
  if (questions.length > ASKED_LISTED)
    fit([`…and ${questions.length - ASKED_LISTED} more the owner was asked about your tasks.`]);
  // The machine's list was cut: a question of this ferret's may stand beyond it, and saying nothing would make it ask the same thing again.
  if (read.more) fit([MORE_QUESTIONS_SENTENCE]);

  // What he answered on the old board stands before the topics: it is what a ferret most needs to see.
  let oldAnsweredShown = 0;
  if (oldAnswered.length > 0) {
    fit(['Old-kind items he answered (no topic), newest first:']);
    for (const item of oldAnswered.slice(0, OLD_ANSWERED))
      if (
        fit([
          `  ${item.id}  ${plain(item.title ?? item.subject, 100)}  · ${oldWords(item)} · answered ${stamp(item.resolvedAt, nowMs)}`,
        ])
      )
        oldAnsweredShown += 1;
  }

  // THE TOPICS ARE FILLED IN TWO ROUNDS, so that the 8 KB page never loses what he said or what stops work behind a topic that came first:
  // ROUND 1, for EVERY topic in its order: its title line, its answered items and its Requests with their words, and the count of the answered
  // ones not listed. A topic whose round-1 block does not fit is one line with its counts, or hidden. ROUND 2, in the order of the topics: the
  // first-page line, the other open items one by one, and the counts, as far as the page reaches. The lines are put in a topic's own order after
  // both rounds, so a page where everything fits reads as it always did.
  const size = (block: readonly string[]): number => Buffer.byteLength(`\n${block.join('\n')}`);
  const reserve = (block: readonly string[]): boolean => {
    const need = size(block);
    if (used + need > ALL_MAX_BYTES) return false;
    used += need;
    return true;
  };
  const mustShow = (item: ItemView): boolean =>
    item.turn === 'answered' || item.turn === 'replied' || requestIds.has(item.id);
  const itemLines = (item: ItemView): string[] => [
    `    ${item.id}  [${item.type}]  ${TURN_WORDS[item.turn]}  · ${item.turn === 'answered' ? 'answered' : 'raised'} ${stamp(item.at, nowMs)}`,
    `      asked: ${item.asked}`,
    ...(item.said === '' ? [] : [`      his answer: ${item.said}${restOfAnswer(item.said, item.id)}`]),
  ];
  interface Drawn {
    readonly view: TopicView;
    mode: 'full' | 'line' | 'hidden';
    firstPage: boolean;
    readonly kept: boolean[];
    omitted: number;
    theirLines: boolean;
    openLine: boolean;
    closedLine: boolean;
  }
  const topicHead = (view: TopicView): string =>
    `${topicReference(view.id)}  ${view.title}  · last changed ${stamp(view.at, nowMs)}`;
  const answeredMoreLine = (view: TopicView): string[] =>
    view.answeredMore > 0
      ? [
          `    …and ${view.answeredMore} more answered by him, not listed: fy topic items ${typed(view.id)} --state answered`,
        ]
      : [];
  const openMoreLine = (view: TopicView, extra: number): string[] =>
    view.openMore + extra > 0 ? [`    …and ${view.openMore + extra} more open: fy topic show ${typed(view.id)}`] : [];
  const theirLines = (view: TopicView): string[] => {
    const lines = view.theirs
      .slice(0, THEIRS_PER_TOPIC)
      .map(item => `    ${item.id}  ${whoseMark(ferret, item.whose)}: ${item.title}`);
    const more = view.theirs.length - THEIRS_PER_TOPIC;
    if (more > 0) lines.push(`    …and ${more} more of other ferrets: fy topic items ${typed(view.id)}`);
    return lines;
  };
  // Asked only for a topic with older closed items.
  const closedLine = (view: TopicView): string[] => [
    `    older closed items are not listed: fy topic items ${typed(view.id)} --state closed`,
  ];
  let hidden = 0;
  let hiddenAnswered = 0;
  let shrunk = 0;
  const drawn: Drawn[] = [];
  // Round 1.
  for (const view of topics) {
    const entry: Drawn = {
      view,
      mode: 'full',
      firstPage: false,
      kept: view.items.map(() => false),
      omitted: 0,
      theirLines: false,
      openLine: false,
      closedLine: false,
    };
    drawn.push(entry);
    const core = [
      topicHead(view),
      ...view.items.flatMap(item => (mustShow(item) ? itemLines(item) : [])),
      ...answeredMoreLine(view),
    ];
    if (reserve(core)) {
      view.items.forEach((item, at) => {
        entry.kept[at] = mustShow(item);
      });
      continue;
    }
    // Too big for what is left: one line with the counts, never nothing.
    const counts = [
      ...(view.answered > 0 ? [`${view.answered} answered by him, your turn`] : []),
      `${view.open} open`,
      ...(view.gotIts > 0 ? [`${view.gotIts} Got it answered`] : []),
    ];
    const oneLine = [
      `${topicReference(view.id)}  ${view.title}  · ${counts.join(', ')}: fy topic show ${typed(view.id)}${view.moreClosed ? `; older closed: fy topic items ${typed(view.id)} --state closed` : ''}`,
    ];
    if (reserve(oneLine)) {
      entry.mode = 'line';
      shrunk += 1;
      continue;
    }
    entry.mode = 'hidden';
    hidden += 1;
    hiddenAnswered += view.answered;
  }
  // WHAT HE ANSWERED ON NO TOPIC, AND THE REQUESTS ON NO TOPIC, are held in round 1 too (after every topic's own answers, before round 2): the
  // ordinary open items of the topics must never push them to "Not shown". They are printed where they always stood.
  const answeredNoTopicBlock = (item: OwnItem): string[] => [
    `  ${item.id}${item.request === true ? '  [Request]' : ''}  ${plain(item.title, 100)}${place(item)}  · answered ${stamp(item.at, nowMs)}${item.said === undefined || item.said === '' ? '' : ` · his answer: ${item.said}${restOfAnswer(item.said, item.id)}`}`,
  ];
  const noTopicBlock = (item: OwnItem): string[] => [
    `  ${item.id}${item.request === true ? '  [Request]' : ''}  ${plain(item.title, 100)}  · ${
      TURN_WORDS[turnOfOpen(item.waiting, item.said)]
    } · since ${stamp(item.at, nowMs)}${place(item)}${item.said === undefined ? '' : ` · he wrote: ${item.said}${restOfAnswer(item.said, item.id)}`}`,
  ];
  const answeredNoTopicHeader = `Items${topicsFailure === undefined ? ` ${onNone}` : ''} that he answered, newest first (your turn):`;
  const noTopicHeader =
    topicsFailure === undefined
      ? `Open items ${onNone}:`
      : 'Open items (topics are off, so none is shown with its topic):';
  const held = new Set<string>();
  let answeredHeaderHeld = false;
  let noTopicHeaderHeld = false;
  for (const item of answeredNoTopic) {
    const block = [...(answeredHeaderHeld ? [] : [answeredNoTopicHeader]), ...answeredNoTopicBlock(item)];
    if (!reserve(block)) continue;
    answeredHeaderHeld = true;
    held.add(item.id);
  }
  for (const item of noTopic.filter(each => each.request === true || each.said !== undefined)) {
    const block = [...(noTopicHeaderHeld ? [] : [noTopicHeader]), ...noTopicBlock(item)];
    if (!reserve(block)) continue;
    noTopicHeaderHeld = true;
    held.add(item.id);
  }
  // Round 2: what is left of the page, topic by topic.
  let omittedOpen = 0;
  for (const entry of drawn) {
    if (entry.mode !== 'full') continue;
    const { view } = entry;
    if (view.first !== '') entry.firstPage = reserve([`    first page: ${view.first}`]);
    let room = true;
    view.items.forEach((item, at) => {
      if (entry.kept[at] === true) return;
      if (room && reserve(itemLines(item))) entry.kept[at] = true;
      else {
        room = false;
        entry.omitted += 1;
      }
    });
    omittedOpen += entry.omitted;
    const wantsLine = view.openMore + entry.omitted > 0;
    entry.openLine = wantsLine && reserve(openMoreLine(view, entry.omitted));
    // The line that says "and N more open" did not fit: the ones it would have counted are counted in the note instead, never nowhere.
    if (wantsLine && !entry.openLine) omittedOpen += view.openMore;
    entry.theirLines = view.theirs.length > 0 && reserve(theirLines(view));
    entry.closedLine = view.moreClosed && reserve(closedLine(view));
  }
  let byChoiceShown = 0;
  for (const entry of drawn) {
    const { view } = entry;
    if (entry.mode === 'hidden') continue;
    if (entry.mode === 'line') {
      const counts = [
        ...(view.answered > 0 ? [`${view.answered} answered by him, your turn`] : []),
        `${view.open} open`,
        ...(view.gotIts > 0 ? [`${view.gotIts} Got it answered`] : []),
      ];
      lines.push(
        `${topicReference(view.id)}  ${view.title}  · ${counts.join(', ')}: fy topic show ${typed(view.id)}${view.moreClosed ? `; older closed: fy topic items ${typed(view.id)} --state closed` : ''}`,
      );
      continue;
    }
    lines.push(
      topicHead(view),
      ...(entry.firstPage ? [`    first page: ${view.first}`] : []),
      ...view.items.flatMap((item, at) => (entry.kept[at] === true ? itemLines(item) : [])),
      ...answeredMoreLine(view),
      ...(entry.openLine ? openMoreLine(view, entry.omitted) : []),
      ...(entry.theirLines ? theirLines(view) : []),
      ...(entry.closedLine ? closedLine(view) : []),
    );
    byChoiceShown += view.items.filter((item, at) => entry.kept[at] === true && item.byChoice === true).length;
  }

  let oldHidden = 0;
  if (old.length > 0) fit(['Old-kind items (no topic):']);
  for (const [index, item] of old.entries()) {
    const view = agendaState(item as AgendaItem);
    const turn =
      view.state === 'resting'
        ? `the owner replied, your turn (since ${stamp(view.since, nowMs)})`
        : view.state === 'snoozed'
          ? 'put on Later by him'
          : 'asked, no answer yet';
    const block = [
      `  ${item.id}  ${plain(item.title ?? item.subject, 100)}  · ${turn} · raised ${stamp(item.waitingSince, nowMs)}`,
    ];
    if (index >= OLD_ITEMS || !fit(block)) oldHidden += 1;
  }

  let answeredHidden = 0;
  if (answeredNoTopic.length > 0) {
    if (answeredHeaderHeld) lines.push(answeredNoTopicHeader);
    else fit([answeredNoTopicHeader]);
  }
  for (const item of answeredNoTopic) {
    const block = answeredNoTopicBlock(item);
    if (held.has(item.id)) lines.push(...block);
    else if (!fit(block)) answeredHidden += 1;
  }
  let noTopicHidden = 0;
  if (noTopic.length > 0) {
    if (noTopicHeaderHeld) lines.push(noTopicHeader);
    else fit([noTopicHeader]);
  }
  for (const [index, item] of noTopic.entries()) {
    const block = noTopicBlock(item);
    if (held.has(item.id)) lines.push(...block);
    else if (index >= NO_TOPIC_ITEMS || !fit(block)) noTopicHidden += 1;
  }

  const notes: string[] = [];
  if (topicsFailure !== undefined)
    notes.push(
      topicsAreOff(topicsFailure)
        ? 'Topics are off on this machine: your items are listed without their topics.'
        : 'Your topics could not be read: run `fy agenda all` again.',
    );
  if (answeredHidden > 0)
    notes.push(
      `Not shown: ${plural(answeredHidden, 'answered item')} ${onNone} (the page holds at most ${ALL_MAX_BYTES / 1024} KB).`,
    );
  if (noTopicHidden > 0)
    notes.push(
      `Not shown: ${noTopicHidden} more open items ${onNone} (the page holds at most ${ALL_MAX_BYTES / 1024} KB).`,
    );
  if (hidden > 0)
    notes.push(
      `Not shown: ${plural(hidden, 'topic')}${hiddenAnswered > 0 ? `, ${plural(hiddenAnswered, 'answered item')} among them` : ''} (the page holds at most ${ALL_MAX_BYTES / 1024} KB). \`fy topic ls\` lists the topics; \`fy topic show <id>\` reads one.`,
    );
  if (shrunk > 0) notes.push(`${plural(shrunk, 'topic')} shown as one line: \`fy topic show <id>\` reads one.`);
  if (owed > 0) notes.push('Done with an answered item? `fy agenda done <id> --result "<what came out>"`.');
  if (gotItsTotal > 0) notes.push('A Got it he answered owes little: `fy topic show <id>` lists it with the topic.');
  if (oldHidden > 0) notes.push(`Not shown: ${oldHidden} old-kind items. \`fy agenda ls\` lists them.`);
  if (oldAnswered.length > oldAnsweredShown)
    notes.push(`${oldAnswered.length - oldAnsweredShown} more old-kind items he answered: \`fy agenda history\`.`);
  if (oldAnsweredShown > 0)
    notes.push('A note he wrote beside an old answer is in the conversation: `fy transcript <your id> --tail`.');
  if (notices > 0) notes.push(`${plural(notices, 'notice')} read, not answered: \`fy agenda ls\`.`);
  if (unreadIds.length > 0)
    notes.push(
      `Not read in time: ${plural(unreadIds.length, 'topic')}: ${unreadIds.slice(0, UNREAD_IDS_NAMED).map(topicReference).join(', ')}${unreadIds.length > UNREAD_IDS_NAMED ? ', …' : ''}. \`fy topic show <id>\` reads one.`,
    );
  if (unread > 0) notes.push(`${plural(unread, 'item')} shown by title only (could not be read in time).`);
  if (omittedOpen > 0)
    notes.push(
      `Not listed: ${plural(omittedOpen, 'open item')} on the topics above, counted only (the page holds at most ${ALL_MAX_BYTES / 1024} KB): \`fy topic show <id>\` reads a topic.`,
    );
  if (byChoiceShown > 0)
    notes.push(
      `${plural(byChoiceShown, 'item')} on the topics further down ${byChoiceShown === 1 ? 'is' : 'are'} shown by title only, to keep this page short: \`fy topic agenda show <id>\` reads one.`,
    );
  if (listIncomplete) notes.push('The topic list goes on past what was read: `fy topic ls`.');
  if (snapshot === undefined) notes.push('Your old-kind board was not read: `fy agenda ls`.');
  notes.push(
    `Messages you still owe a reply to: \`fy transcript ${plain(ferret, 60)} --tail\`, answer with \`fy reply <id> <text>\`.`,
  );
  if (
    topics.length === 0 &&
    noTopic.length === 0 &&
    topicsFailure === undefined &&
    old.length === 0 &&
    oldAnswered.length === 0 &&
    notices === 0 &&
    unreadIds.length === 0 &&
    snapshot !== undefined &&
    !listIncomplete
  )
    notes.unshift(
      'You hold no open topics or items. You answer to the owner: put the result on an item (`fy agenda add --file f`). Work that goes on stands on a topic (`fy topic new --file t.yaml`).',
    );
  // The last thing read before the answer is written: where that answer goes. (A helper never gets here: its page is one line.)
  notes.push(
    'Only what stands on the agenda is guaranteed to reach the owner, this chat may never be read: put your answer on an item (`fy agenda add --file f`, or `put` on an open one) BEFORE you write it here. One that only names items that are open already needs none.',
  );
  lines.push('', ...notes);
  return lines.join('\n');
}
