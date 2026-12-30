import type { AskAbout, AskFull, AskId, AskRow } from '../../../contract/v2/index.ts';
import {
  clipAtWord,
  fitRow,
  harnessPromptFlag,
  NOTICE_LINE_LENGTH,
  requestFlag,
  toldFlag,
} from '../../../contract/v2/index.ts';

/** One row of `asks`, as SQLite hands it back (snake_case, `null` for absent). */
export interface AskDb {
  readonly id: number;
  readonly kind: AskRow['type'];
  readonly state: AskRow['state'];
  readonly title: string;
  readonly why: string;
  readonly recommendation: string | null;
  readonly how_to_resolve: string | null;
  readonly context: string | null;
  readonly options_json: string | null;
  readonly fields_json: string | null;
  readonly urgency: number;
  readonly waiting: 'owner' | 'ferret';
  readonly snoozed_until: string | null;
  readonly about_kind: AskAbout['kind'];
  readonly about_ref: string | null;
  readonly from_ferret: string | null;
  readonly raised_by: AskRow['raisedBy'];
  readonly raiser: string;
  readonly raise_key: string | null;
  readonly raised_at: string;
  readonly closed_at: string | null;
  readonly close_reason: string | null;
  readonly answer_json: string | null;
  readonly answered_by: string | null;
  readonly version: number;
  readonly summary: string;
  readonly wording: string;
  /** The ferret in whose chat an ask about a task stands (`chats/statements.ts`): no column, so only a read that looks it up has it. */
  readonly chat?: string | null;
}

/** The columns a LIST needs: never the body (`why`, `context`, `options`, tabs). */
export const ROW_COLUMNS =
  'id, kind, state, title, urgency, waiting, snoozed_until, about_kind, about_ref, from_ferret, raised_by, raiser, raise_key, raised_at, summary, answered_by, version';

export type AskListDb = Pick<
  AskDb,
  | 'id'
  | 'kind'
  | 'state'
  | 'title'
  | 'urgency'
  | 'waiting'
  | 'snoozed_until'
  | 'about_kind'
  | 'about_ref'
  | 'from_ferret'
  | 'raised_by'
  | 'raiser'
  | 'raise_key'
  | 'raised_at'
  | 'summary'
  | 'answered_by'
  | 'version'
>;

/** How many rounds an agenda item whose round is a Got it has; null for every other ask. One lookup by primary key a row. */
export const GOT_IT_ROUNDS =
  "(SELECT CASE WHEN asks.waiting = 'ferret' AND EXISTS (SELECT 1 FROM ask_acts c WHERE c.ask_id = asks.id AND c.effect = 'needs-info' AND (c.by = 'host' OR c.by LIKE 'device:%') AND c.seq > COALESCE((SELECT max(x.seq) FROM ask_acts x WHERE x.ask_id = asks.id AND x.effect <> 'needs-info'), 0)) THEN NULL ELSE json_array_length(o.body_json, '$.rounds') END FROM ask_objects o WHERE o.ask_id = asks.id AND o.action = 'got-it') AS got_it_rounds";

/** When a ferret's open notice got its last words (each writing of them is one `ask_versions` row); null for every other ask. One lookup by primary key a row. */
export const SAID_AT =
  "(SELECT w.at FROM ask_versions w WHERE w.ask_id = asks.id AND asks.kind = 'notice' AND asks.state = 'open' AND asks.raised_by = 'agent' ORDER BY w.v DESC LIMIT 1) AS said_at";

export const idText = (id: number): AskId => `A${id}` as AskId;
export const idNumber = (id: string): number => Number(id.slice(1));

/** What the summary column holds: the first words of `why`, one line, cut at a word and then ending in `…`. */
export const summaryOf = (why: string): string => {
  const [first = '', ...rest] = why.trim().split(/\r?\n/u);
  // Several lines whose first one is a whole sentence: that sentence alone is the summary, never the points under it.
  const sentence = first.trim();
  return rest.some(line => line.trim() !== '') && /[.!?]$/u.test(sentence)
    ? clipAtWord(sentence, NOTICE_LINE_LENGTH)
    : clipAtWord(why, NOTICE_LINE_LENGTH);
};

/**
 * A summary as a LIST shows it: plain text, so the backticks around code are left out and the code stays. Only for what is read as a
 * list line, after masking; the stored summary keeps its marks, because an old ask's "where we are" is drawn with them.
 */
export const plainLine = (summary: string): string => summary.replaceAll('`', '').trim();

const aboutOf = (kind: AskAbout['kind'], ref: string | null): AskAbout =>
  (kind === 'machine' ? { kind } : { kind, ref: ref ?? '' }) as AskAbout;

/**
 * Who the ask waits on: `snoozed` while its `snoozed_until` lies ahead (nobody's turn), else what the row says. A snooze
 * whose time has passed reads as the owner's turn at once; the wake job then clears the column.
 */
export const waitingOf = (
  row: Pick<AskDb, 'state' | 'waiting' | 'snoozed_until'>,
  now: string,
): 'owner' | 'ferret' | 'snoozed' =>
  row.state === 'open' && row.snoozed_until !== null && row.snoozed_until > now ? 'snoozed' : row.waiting;

export function toRow(
  row: AskListDb & {
    readonly got_it_rounds?: number | null;
    readonly said_at?: string | null;
    readonly open_acts?: number;
    readonly chat?: string | null;
  },
  now: string,
): AskRow {
  const waiting = waitingOf(row, now);
  const summary = plainLine(row.summary);
  const id = idText(row.id);
  return fitRow({
    id,
    ref: `^${id}`,
    type: row.kind,
    state: row.state,
    title: row.title,
    urgency: row.urgency,
    waiting,
    ...(waiting === 'snoozed' && row.snoozed_until !== null ? { snoozedUntil: row.snoozed_until } : {}),
    about: aboutOf(row.about_kind, row.about_ref),
    ...(row.from_ferret === null ? {} : { from: row.from_ferret }),
    ...(row.chat == null ? {} : { chat: row.chat }),
    raisedBy: row.raised_by,
    raiser: row.raiser,
    at: row.raised_at,
    ...(summary === '' ? {} : { summary }),
    ...harnessPromptFlag(row.raised_by, row.raise_key),
    ...requestFlag({ type: row.kind, raisedBy: row.raised_by, raiser: row.raiser, raiseKey: row.raise_key }),
    ...(row.kind === 'notice' && row.state === 'open' ? { version: row.version } : {}),
    ...(row.said_at != null && row.said_at > row.raised_at ? { saidAt: row.said_at } : {}),
    ...toldFlag({
      type: row.kind,
      from: row.from_ferret,
      raisedBy: row.raised_by,
      raiser: row.raiser,
      raiseKey: row.raise_key,
    }),
    ...(row.open_acts === undefined || row.open_acts === 0 ? {} : { acts: row.open_acts }),
    // An item with a yes on it is never closed by a Got it on its row.
    ...(row.kind !== 'agenda' || row.got_it_rounds == null || (row.open_acts ?? 0) > 0
      ? {}
      : { gotIt: row.got_it_rounds > 1 ? ('again' as const) : ('first' as const) }),
    ...(row.state === 'open' || row.answered_by === null ? {} : { answeredBy: row.answered_by }),
  });
}

/** What a list says of an item beside its columns: how many rounds a Got it has had, and how many yeses wait on it. */
export interface ItemFacts {
  readonly got_it_rounds: number | null;
  readonly open_acts: number;
}

export function toFull(row: AskDb & Partial<ItemFacts>, now: string): AskFull {
  const head = toRow(row, now);
  const options = row.options_json === null ? undefined : (JSON.parse(row.options_json) as AskFull['options']);
  return {
    ...head,
    // The row's own `summary` stays a summary; the full words are `why`.
    why: row.why,
    ...(row.recommendation === null ? {} : { recommendation: row.recommendation }),
    ...(row.how_to_resolve === null ? {} : { howToResolve: row.how_to_resolve }),
    ...(row.context === null ? {} : { context: row.context }),
    ...(options === undefined ? {} : { options }),
    ...(row.closed_at === null ? {} : { closedAt: row.closed_at }),
    ...(row.close_reason === null ? {} : { closeReason: row.close_reason as NonNullable<AskFull['closeReason']> }),
    ...(row.answer_json === null ? {} : { answer: JSON.parse(row.answer_json) as unknown }),
    ...(row.answered_by === null ? {} : { answeredBy: row.answered_by }),
    version: row.version,
    ...(row.raise_key === null ? {} : { raiseKey: row.raise_key }),
  };
}
