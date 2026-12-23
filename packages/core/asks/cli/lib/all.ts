import { agendaState, type AgendaItem, AgendaListSnapshotSchema } from '@ferretry/core-asks/contract';
import { clipText } from '../../contract/v2/text.ts';

/**
 * `fy agenda all`: ONE page with everything a ferret is juggling: its own open topics, the items open on them (asked, and
 * answered while it was busy), then its old-kind items that sit on no topic. It is what a ferret is handed after a
 * compaction, so it is bounded twice: at most {@link ALL_MAX_BYTES} of text (what does not fit is COUNTED and named by the
 * command that shows it, never cut silently) and one deadline for every read (the caller's `signal`).
 *
 * It uses only reads that exist (`GET /v1/topics`, `/v1/topics/:id`, `/v1/agendas/:id`, the ferret's own board), so no
 * contract moves. What it prints is DATA the ferret and the owner wrote: control characters are replaced and every line
 * is clipped. Secrets are masked by the daemon's own reads, the same ones `fy topic show` and `fy agenda show` use.
 */

/** The most the page may weigh (bytes of UTF-8). */
const ALL_MAX_BYTES = 8 * 1024;
/** The reads of one page, all of them: after this the page says what it did not read. */
export const ALL_BUDGET_MS = 3_000;

const LIST_PAGE = 200;
const MAX_LIST_PAGES = 50;
const PARALLEL = 8;
/** Items listed under one topic, and old-kind items listed in all. */
const ITEMS_PER_TOPIC = 6;
const OLD_ITEMS = 12;
/** Kept back from the budget for the footer lines. */
const FOOTER_BYTES = 900;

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
}
interface TopicReadShape {
  readonly topic: {
    readonly title: string;
    readonly premise: string;
    readonly tabs: readonly { readonly body: string }[];
  };
  readonly agendas: readonly Summary[];
  readonly updatedAt: string;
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
        };
      };
    }[];
  };
}

/** One item as the page shows it. */
interface ItemView {
  readonly id: string;
  readonly type: string;
  readonly turn: 'ferret' | 'owner';
  readonly asked: string;
  readonly said: string;
  readonly at: string;
}
interface TopicView {
  readonly id: string;
  readonly title: string;
  readonly first: string;
  readonly at: string;
  readonly items: readonly ItemView[];
  readonly moreItems: number;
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
  ];
  return plain(parts.join(' '), 200);
};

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

/** Runs `work` over `items` with at most `PARALLEL` at once; each result is kept in its place, a failure as `undefined`. */
async function pool<In, Out>(items: readonly In[], work: (item: In) => Promise<Out>): Promise<(Out | undefined)[]> {
  const results: (Out | undefined)[] = Array.from({ length: items.length });
  let next = 0;
  const lane = async (): Promise<void> => {
    for (;;) {
      const at = next++;
      if (at >= items.length) return;
      try {
        results[at] = await work(items[at] as In);
      } catch {
        results[at] = undefined;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, lane));
  return results;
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

/** The page. Throws when the topic list cannot be read at all (the caller prints the sentence and exits 1). */
export async function agendaAll(client: AllClient, options: AllOptions): Promise<string> {
  const { ferret, nowMs, signal } = options;
  const now = new Date(nowMs).toISOString();
  const head = `Your topics and agenda items (${ferret}) — read ${now}`;
  if (options.helper)
    return [
      head,
      'You hold no topics and no items: you are a helper, and your lead holds them. Tell your lead what you found.',
    ].join('\n');

  // 1. the topic list (every page: the route has no "mine" filter) and the old-kind board, side by side.
  const board = client
    .call('GET /v1/ferrets/:ferretId/agenda', { params: { ferretId: ferret }, signal })
    .then(answer => AgendaListSnapshotSchema.parse(answer))
    .catch(() => undefined);
  const mine: TopicRow[] = [];
  let listIncomplete = false;
  let cursor: string | undefined;
  for (let pages = 0; ; pages++) {
    if (pages === MAX_LIST_PAGES) {
      listIncomplete = true;
      break;
    }
    const page = (await client.call('GET /v1/topics', {
      query: { limit: String(LIST_PAGE), ...(cursor === undefined ? {} : { cursor }) },
      signal,
    })) as { rows: readonly TopicRow[]; next?: string | null };
    for (const row of page.rows) if (row.from === ferret || row.raiser === ferret) mine.push(row);
    if (page.next === undefined || page.next === null) break;
    cursor = page.next;
  }

  // 2. each own topic, then the items open on it.
  let unread = 0;
  const views = await pool(mine, async (row): Promise<TopicView | undefined> => {
    const read = (await client.call('GET /v1/topics/:id', { params: { id: row.id }, signal })) as TopicReadShape;
    const open = read.agendas.filter(each => each.state === 'open');
    const shown = open.slice(0, ITEMS_PER_TOPIC);
    const items = await pool(shown, async (summary): Promise<ItemView> => {
      const turn = summary.waiting === 'ferret' ? 'ferret' : 'owner';
      let asked = plain(summary.title, 120);
      let said = '';
      try {
        const item = (await client.call('GET /v1/agendas/:id', {
          params: { id: summary.id },
          signal,
        })) as AgendaReadShape;
        asked = plain(`${item.agenda.title} — ${item.agenda.premise}`, 200);
        const reply = item.agenda.rounds.findLast(round => round.reply !== undefined)?.reply;
        if (reply !== undefined && turn === 'ferret') said = sayAnswer(reply.answer);
      } catch {
        unread += 1;
      }
      return { id: summary.id, type: plain(summary.action, 20), turn, asked, said, at: summary.at };
    });
    return {
      id: row.id,
      title: plain(read.topic.title, 100),
      first: firstLine(read.topic),
      at: read.updatedAt,
      items: items.flatMap(each => (each === undefined ? [] : [each])),
      moreItems: open.length - shown.length,
    };
  });
  const topics = views.flatMap(each => (each === undefined ? [] : [each]));
  const topicsUnread = mine.length - topics.length;

  // 3. the old-kind items (no topic): only the ones that are somebody's turn.
  const snapshot = await board;
  const old = (snapshot?.items ?? []).filter(item => item.notice !== true);

  // The topics that owe the most come first: a ferret's own turn, then the owner's, then quiet ones; newest first inside.
  const rank = (view: TopicView): number =>
    view.items.some(item => item.turn === 'ferret') ? 0 : view.items.length > 0 ? 1 : 2;
  topics.sort((left, right) => rank(left) - rank(right) || (left.at < right.at ? 1 : left.at > right.at ? -1 : 0));

  const lines: string[] = [head];
  let used = Buffer.byteLength(lines.join('\n')) + FOOTER_BYTES;
  const fit = (block: readonly string[]): boolean => {
    const size = Buffer.byteLength(`\n${block.join('\n')}`);
    if (used + size > ALL_MAX_BYTES) return false;
    used += size;
    lines.push(...block);
    return true;
  };
  const owed = topics.reduce((sum, view) => sum + view.items.filter(item => item.turn === 'ferret').length, 0);
  const itemsTotal = topics.reduce((sum, view) => sum + view.items.length + view.moreItems, 0);
  lines.push(
    `${topics.length} open topic${topics.length === 1 ? '' : 's'}, ${itemsTotal} open item${itemsTotal === 1 ? '' : 's'} on them` +
      `${owed === 0 ? '' : `, ${owed} answered and waiting on YOU`}` +
      `${old.length === 0 ? '' : `; ${old.length} old-kind item${old.length === 1 ? '' : 's'} on no topic`}.`,
  );
  used += Buffer.byteLength(lines[1] as string);

  let hidden = 0;
  let hiddenItems = 0;
  for (const view of topics) {
    const block = [
      `${view.id}  ${view.title}  · written ${stamp(view.at, nowMs)}`,
      ...(view.first === '' ? [] : [`    first page: ${view.first}`]),
      ...view.items.flatMap(item => [
        `    ${item.id}  [${item.type}]  ${item.turn === 'ferret' ? 'ANSWERED, your turn' : 'asked, no answer yet'}  · written ${stamp(item.at, nowMs)}`,
        `      asked: ${item.asked}`,
        ...(item.said === '' ? [] : [`      his answer: ${item.said}`]),
      ]),
      ...(view.moreItems > 0 ? [`    …and ${view.moreItems} more open: fy topic show ${view.id}`] : []),
    ];
    if (!fit(block)) {
      hidden += 1;
      hiddenItems += view.items.length + view.moreItems;
    }
  }

  let oldHidden = 0;
  if (old.length > 0) {
    fit(['Old-kind items (no topic):']);
    for (const [index, item] of old.entries()) {
      const view = agendaState(item as AgendaItem);
      const turn =
        view.state === 'resting'
          ? `the owner replied, your turn (since ${stamp(view.since, nowMs)})`
          : view.state === 'snoozed'
            ? 'snoozed by the owner'
            : 'asked, no answer yet';
      const last = (item as AgendaItem).conversation?.findLast(entry => entry.by === 'owner');
      const block = [
        `  ${item.id}  ${plain(item.title ?? item.subject, 100)}  · ${turn} · since ${stamp(item.waitingSince, nowMs)}`,
        ...(last === undefined ? [] : [`      his words: ${plain(last.text, 200)}`]),
      ];
      if (index >= OLD_ITEMS || !fit(block)) oldHidden += 1;
    }
  }

  const notes: string[] = [];
  if (hidden > 0)
    notes.push(
      `Not shown: ${hidden} topic${hidden === 1 ? '' : 's'} with ${hiddenItems} open item${hiddenItems === 1 ? '' : 's'} (the page holds at most ${ALL_MAX_BYTES / 1024} KB). \`fy topic ls\` lists the topics; \`fy topic show <id>\` reads one.`,
    );
  if (oldHidden > 0) notes.push(`Not shown: ${oldHidden} old-kind items. \`fy agenda ls\` lists them.`);
  if (topicsUnread > 0)
    notes.push(`Not read in time: ${topicsUnread} topic${topicsUnread === 1 ? '' : 's'}. \`fy topic ls\` lists them.`);
  if (unread > 0) notes.push(`${unread} item${unread === 1 ? '' : 's'} shown by title only (not read in time).`);
  if (listIncomplete) notes.push('The topic list goes on past what was read: `fy topic ls`.');
  if (snapshot === undefined) notes.push('Your old-kind board was not read: `fy agenda ls`.');
  notes.push(
    'Messages you still owe a reply to: `fy transcript ' +
      `${plain(ferret, 60)} --tail\`, answer with \`fy reply <id> <text>\`.`,
  );
  if (topics.length === 0 && old.length === 0 && topicsUnread === 0)
    notes.unshift(
      'You hold no open topics or items. A lead records work with `fy topic new --file t.yaml`; a helper tells its lead.',
    );
  lines.push('', ...notes);
  return lines.join('\n');
}
