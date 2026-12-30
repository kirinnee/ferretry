import { createHash } from 'node:crypto';
import type { Statement } from '@ferretry/kernel/worker-db';
import type { AnswerInput, RaiseParsed } from '../../../contract/v2/index.ts';
import { summaryOf } from './rows.ts';

/** At most this many OPEN asks per ferret (v4's `MAX_AGENDA_PER_SESSION`), enforced in the same statement as the insert. */
export const MAX_OPEN_PER_FERRET = 20;
/**
 * What counts toward it: an open ask that still wants something. One the owner answered that sleeps with its result on it (`topics/new-need.ts`)
 * asks nothing, so twenty results the owner has not pressed never keep their ferret from asking a real question.
 */
export const COUNTS_AS_OPEN =
  "state = 'open' AND kind <> 'topic' AND NOT (waiting = 'ferret' AND kind IN ('agenda', 'notice'))";
/** At most this many versions are kept of an open ask (PLAN §2.1). */
export const MAX_VERSIONS = 20;

/** What the ferret's words are: everything a standing re-raise may replace, hashed so an unchanged wording writes nothing. */
export const wordingOf = (input: RaiseParsed): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        input.kind,
        input.title,
        input.why,
        input.recommendation ?? null,
        input.howToResolve ?? null,
        input.context ?? null,
        input.options ?? null,
        input.fields ?? null,
        input.urgency,
        (input.tabs ?? []).map(tab => [tab.name, tab.body]),
      ]),
    )
    .digest('hex');

const json = (value: unknown): string | null => (value === undefined ? null : JSON.stringify(value));

export interface NewAsk {
  readonly id: number;
  readonly input: RaiseParsed;
  readonly raiser: string;
  readonly raiseKey: string | null;
  readonly at: string;
  /** The same commit closes it again. */
  readonly closesAtOnce?: boolean | undefined;
}

const COLUMNS =
  'id, kind, state, title, why, recommendation, how_to_resolve, context, options_json, fields_json, urgency, waiting, snoozed_until, about_kind, about_ref, from_ferret, raised_by, raiser, raise_key, raised_at, closed_at, close_reason, answer_json, answered_by, version, summary, wording';

/** The one INSERT of an ask; with a `from` it only inserts while that ferret holds fewer than {@link MAX_OPEN_PER_FERRET} open asks. */
export function insertAsk(ask: NewAsk): Statement {
  const { input } = ask;
  const about = input.about;
  const values: unknown[] = [
    ask.id,
    input.kind,
    'open',
    input.title,
    input.why,
    input.recommendation ?? null,
    input.howToResolve ?? null,
    input.context ?? null,
    json(input.options),
    json(input.fields),
    input.urgency,
    'owner',
    null,
    about.kind,
    about.kind === 'machine' ? null : about.ref,
    input.from ?? null,
    input.raisedBy,
    ask.raiser,
    ask.raiseKey,
    ask.at,
    null,
    null,
    null,
    null,
    1,
    summaryOf(input.why),
    wordingOf(input),
  ];
  const marks = values.map(() => '?').join(', ');
  // A topic is nobody's ask to answer: the per-ferret cap of open asks never applies to its INSERT (the count below already leaves topics out).
  if (input.from === undefined || input.kind === 'topic')
    return { sql: `INSERT INTO asks (${COLUMNS}) VALUES (${marks})`, params: values, expectChanges: 1 };
  return {
    sql: `INSERT INTO asks (${COLUMNS}) SELECT ${marks} WHERE (SELECT count(*) FROM asks WHERE from_ferret = ? AND ${COUNTS_AS_OPEN}) < ?`,
    // One that is closed again in the same commit takes no place among the open ones.
    params: [...values, input.from, MAX_OPEN_PER_FERRET + (ask.closesAtOnce === true ? 1 : 0)],
    expectChanges: 1,
  };
}

export const insertKey = (raiser: string, raiseKey: string, id: number): Statement => ({
  sql: 'INSERT INTO raise_keys (raiser, raise_key, ask_id) VALUES (?, ?, ?) ON CONFLICT (raiser, raise_key) DO NOTHING',
  params: [raiser, raiseKey, id],
  expectChanges: 1,
});

/** A standing raise after the old ask closed: the key moves to the new ask, only if it still points at the closed one. */
export const repointKey = (raiser: string, raiseKey: string, from: number, to: number): Statement => ({
  sql: 'UPDATE raise_keys SET ask_id = ? WHERE raiser = ? AND raise_key = ? AND ask_id = ?',
  params: [to, raiser, raiseKey, from],
  expectChanges: 1,
});

export const insertTabs = (id: number, input: RaiseParsed): Statement[] =>
  (input.tabs ?? []).map((tab, ord) => ({
    sql: 'INSERT INTO ask_tabs (ask_id, tab, ord, body) VALUES (?, ?, ?, ?)',
    params: [id, tab.name, ord, tab.body],
  }));

export const deleteTabs = (id: number): Statement => ({ sql: 'DELETE FROM ask_tabs WHERE ask_id = ?', params: [id] });

/**
 * The prune that keeps the newest {@link MAX_VERSIONS} version ROWS of one ask. It counts rows, not version numbers: `asks.version`
 * also moves with no row (later, a snooze wake, an archive, an answer), so a prune by number could delete the very version a
 * rewrite just replaced. Fewer than that many rows: the sub-select is NULL and nothing goes.
 */
export const pruneVersions = (id: number): Statement => ({
  sql: `DELETE FROM ask_versions WHERE ask_id = ? AND v < (SELECT v FROM ask_versions WHERE ask_id = ? ORDER BY v DESC LIMIT 1 OFFSET ${String(MAX_VERSIONS - 1)})`,
  params: [id, id],
});

/** One version row (the words as they stood) and the prune that keeps the last {@link MAX_VERSIONS}. */
export const insertVersion = (
  id: number,
  version: number,
  at: string,
  input: RaiseParsed,
  /** More keys of the row's JSON (the fact that an item is finished). A reader that does not know a key ignores it. */
  extra: Record<string, unknown> = {},
): Statement[] => [
  {
    sql: 'INSERT INTO ask_versions (ask_id, v, at, summary, content_json) VALUES (?, ?, ?, ?, ?)',
    params: [
      id,
      version,
      at,
      summaryOf(input.why),
      JSON.stringify({
        title: input.title,
        why: input.why,
        recommendation: input.recommendation,
        howToResolve: input.howToResolve,
        context: input.context,
        options: input.options,
        urgency: input.urgency,
        tabs: input.tabs,
        kind: input.kind,
        fields: input.fields,
        ...extra,
      }),
    ],
  },
  pruneVersions(id),
];

/** The ferret re-worded its standing ask: replace the words in place, one version up, only if nobody moved it first. */
export const replaceWording = (
  id: number,
  version: number,
  input: RaiseParsed,
  /** The ferret answered the owner in the same write: the turn is the owner's again. */
  backToOwner = false,
): Statement => ({
  sql: `UPDATE asks SET title = ?, why = ?, recommendation = ?, how_to_resolve = ?, context = ?, options_json = ?, fields_json = ?,
        urgency = ?, summary = ?, wording = ?${backToOwner ? ", waiting = 'owner'" : ''}, version = version + 1 WHERE id = ? AND version = ? AND state = 'open'`,
  params: [
    input.title,
    input.why,
    input.recommendation ?? null,
    input.howToResolve ?? null,
    input.context ?? null,
    json(input.options),
    json(input.fields),
    input.urgency,
    summaryOf(input.why),
    wordingOf(input),
    id,
    version,
  ],
  expectChanges: 1,
});

/**
 * Before an item is finished, every version row that does not say what shape it had (older rows, and rows of the program of today) is told
 * it: its kind and its form fields. The Log then draws each old version as the question it was, not as the notice the item became.
 */
export const backfillVersionShape = (id: number, kind: string, fieldsJson: string | null): Statement => ({
  sql: "UPDATE ask_versions SET content_json = json_set(content_json, '$.kind', ?, '$.fields', json(?)) WHERE ask_id = ? AND json_extract(content_json, '$.kind') IS NULL",
  params: [kind, fieldsJson ?? 'null', id],
});

/**
 * The ferret finished an item: it becomes a notice (a Got it) carrying the result, open and quiet. One the owner had answered goes on sleeping
 * (it waits on its ferret, as an item object does: `topics/new-need.ts`); one never answered waits on them. His answer stays in
 * the feed (`ask_acts`), the old words in the version row before this one. Only an open or answered row of a kind a ferret raises.
 */
export const finishAsk = (id: number, version: number, input: RaiseParsed): Statement => ({
  sql: `UPDATE asks SET kind = 'notice', why = ?, recommendation = NULL, how_to_resolve = ?, context = NULL, options_json = NULL, fields_json = NULL,
        state = 'open', waiting = CASE WHEN state = 'answered' THEN 'ferret' ELSE 'owner' END, snoozed_until = NULL, closed_at = NULL, close_reason = NULL, answer_json = NULL, answered_by = NULL,
        urgency = ?, summary = ?, wording = ?, version = version + 1
        WHERE id = ? AND version = ? AND state IN ('open', 'answered') AND kind NOT IN ('topic', 'agenda', 'input', 'permission')`,
  params: [input.why, input.howToResolve ?? null, input.urgency, summaryOf(input.why), wordingOf(input), id, version],
  expectChanges: 1,
});

/** A guarded state change: it only happens to the OPEN ask at the version the decision was made on. */
export const moveAsk = (
  id: number,
  version: number,
  set: {
    readonly state?: string;
    readonly waiting?: string;
    readonly snoozedUntil?: string | null;
    readonly closedAt?: string;
    readonly closeReason?: string;
    readonly answer?: AnswerInput;
    readonly answeredBy?: string;
  },
): Statement => {
  const columns: string[] = [];
  const params: unknown[] = [];
  const add = (column: string, value: unknown): void => {
    columns.push(`${column} = ?`);
    params.push(value);
  };
  if (set.state !== undefined) add('state', set.state);
  if (set.waiting !== undefined) add('waiting', set.waiting);
  if (set.snoozedUntil !== undefined) add('snoozed_until', set.snoozedUntil);
  if (set.closedAt !== undefined) add('closed_at', set.closedAt);
  if (set.closeReason !== undefined) add('close_reason', set.closeReason);
  if (set.answer !== undefined) add('answer_json', JSON.stringify(set.answer));
  if (set.answeredBy !== undefined) add('answered_by', set.answeredBy);
  return {
    sql: `UPDATE asks SET ${columns.join(', ')}, version = version + 1 WHERE id = ? AND state = 'open' AND version = ?`,
    params: [...params, id, version],
    expectChanges: 1,
  };
};

/**
 * The raiser says how an agenda the owner ANSWERED came out (`approved`, `changes-asked`…): only the reason is written. The state, the
 * answer, who gave it and the time it ended stay as they were recorded, and an agenda that already has a reason keeps it (once).
 */
export const settleAnswered = (id: number, version: number, reason: string): Statement => ({
  sql: `UPDATE asks SET close_reason = ?, version = version + 1
        WHERE id = ? AND kind = 'agenda' AND state = 'answered' AND close_reason IS NULL AND version = ?`,
  params: [reason, id, version],
  expectChanges: 1,
});

export interface NewAct {
  readonly answerId: string;
  readonly askId: number;
  readonly raiser: string;
  readonly raiseKey: string | null;
  readonly by: string;
  readonly answer: AnswerInput;
  readonly at: string;
}

/** The act joins the feed in the machine-wide owner order, which is read and advanced inside the same transaction. */
export const insertAct = (act: NewAct): Statement[] => [
  {
    sql: `INSERT INTO ask_acts (answer_id, seq, ask_id, raiser, raise_key, by, effect, answer_json, at)
          VALUES (?, (SELECT value + 1 FROM counters WHERE name = 'owner-seq'), ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      act.answerId,
      act.askId,
      act.raiser,
      act.raiseKey,
      act.by,
      act.answer.effect,
      JSON.stringify(act.answer),
      act.at,
    ],
    expectChanges: 1,
  },
  { sql: "UPDATE counters SET value = value + 1 WHERE name = 'owner-seq'", params: [], expectChanges: 1 },
];

export const insertMessage = (askId: number, who: string, text: string, at: string): Statement => ({
  sql: 'INSERT INTO ask_messages (ask_id, seq, who, text, at) SELECT ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ? FROM ask_messages WHERE ask_id = ?',
  params: [askId, who, text, at, askId],
  expectChanges: 1,
});
