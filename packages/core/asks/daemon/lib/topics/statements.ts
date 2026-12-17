import { createHash } from 'node:crypto';
import type { Statement } from '@ferretry/kernel/worker-db';
import type { RaiseParsed } from '../../../contract/v2/index.ts';
import type { Plan } from '../store/queries.ts';
import { MAX_VERSIONS, insertAsk } from '../store/statements.ts';
import { summaryOf } from '../store/rows.ts';

/** What the two objects write: the ask row's own columns, and the document the row has no column for. */
export interface ObjectWrite {
  readonly kind: 'topic' | 'agenda';
  readonly title: string;
  readonly premise: string;
  readonly context: string;
  /** The part with no column: a topic's tabs, an agenda's whereWeAre, rounds and links (JSON). */
  readonly document: unknown;
  readonly topicId: number | null;
  readonly urgency: number;
}

/** The hash a whole write is compared by: an identical document is a no-op (no version, whatever its etag). */
export const wordingOfObject = (write: ObjectWrite): string =>
  createHash('sha256')
    .update(JSON.stringify([write.kind, write.title, write.premise, write.context, write.document, write.topicId]))
    .digest('hex');

const asRaise = (
  write: ObjectWrite,
  who: { readonly from?: string; readonly raisedBy: 'human' | 'agent' | 'daemon' },
): RaiseParsed => ({
  kind: write.kind,
  title: write.title,
  why: write.premise,
  ...(write.context === '' ? {} : { context: write.context }),
  urgency: write.urgency,
  about: { kind: 'machine' },
  ...(who.from === undefined ? {} : { from: who.from }),
  raisedBy: who.raisedBy,
});

/**
 * A new topic or agenda: the ask row (the one INSERT every ask has, so the per-ferret cap of open asks applies to an agenda and
 * never to a topic), the wording the whole-write compares, the topic's resting turn (a topic is nobody's to answer) and the document.
 */
export function insertObject(input: {
  readonly id: number;
  readonly write: ObjectWrite;
  readonly raiser: string;
  readonly from?: string;
  readonly raisedBy: 'human' | 'agent' | 'daemon';
  readonly at: string;
}): Statement[] {
  const { id, write, at } = input;
  return [
    insertAsk({ id, input: asRaise(write, input), raiser: input.raiser, raiseKey: null, at }),
    {
      sql: 'UPDATE asks SET wording = ?, waiting = ? WHERE id = ?',
      params: [wordingOfObject(write), write.kind === 'topic' ? 'ferret' : 'owner', id],
      expectChanges: 1,
    },
    {
      sql: 'INSERT INTO ask_objects (ask_id, topic_id, body_json, updated_at) VALUES (?, ?, ?, ?)',
      params: [id, write.topicId, JSON.stringify(write.document), at],
      expectChanges: 1,
    },
    ...versionOf(id, 1, at, write),
  ];
}

/** The words of one version (what the Log reads: an old premise moves there when the topic is rewritten). */
function versionOf(id: number, version: number, at: string, write: ObjectWrite): Statement[] {
  return [
    {
      sql: 'INSERT INTO ask_versions (ask_id, v, at, summary, content_json) VALUES (?, ?, ?, ?, ?)',
      params: [
        id,
        version,
        at,
        summaryOf(write.premise),
        JSON.stringify({ title: write.title, why: write.premise, context: write.context, document: write.document }),
      ],
    },
    { sql: 'DELETE FROM ask_versions WHERE ask_id = ? AND v <= ?', params: [id, version - MAX_VERSIONS] },
  ];
}

/**
 * The whole write of an existing object: the row, the document and a new version, only when nobody moved it first. `reopen` brings
 * back what was parked: an archived topic is open again, and an answered agenda whose thread moved on waits for its owner again.
 */
export function rewriteObject(input: {
  readonly id: number;
  readonly version: number;
  readonly write: ObjectWrite;
  readonly reopen: boolean;
  readonly at: string;
}): Statement[] {
  const { id, version, write, at } = input;
  const reopening = input.reopen
    ? ", state = 'open', waiting = " +
      (write.kind === 'topic' ? "'ferret'" : "'owner'") +
      ', closed_at = NULL, close_reason = NULL, answer_json = NULL, answered_by = NULL, snoozed_until = NULL'
    : '';
  return [
    {
      sql: `UPDATE asks SET title = ?, why = ?, context = ?, urgency = ?, summary = ?, wording = ?, version = version + 1${reopening}
            WHERE id = ? AND version = ? AND kind = ?`,
      params: [
        write.title,
        write.premise,
        write.context === '' ? null : write.context,
        write.urgency,
        summaryOf(write.premise),
        wordingOfObject(write),
        id,
        version,
        write.kind,
      ],
      expectChanges: 1,
    },
    {
      sql: 'UPDATE ask_objects SET body_json = ?, updated_at = ? WHERE ask_id = ?',
      params: [JSON.stringify(write.document), at, id],
      expectChanges: 1,
    },
    ...versionOf(id, version + 1, at, write),
  ];
}

/** Parks a topic nothing runs on: it leaves the open list and stays readable and searchable (nothing is deleted). An agenda opened meanwhile refuses it. */
export const archiveTopic = (id: number, at: string): Statement => ({
  sql: `UPDATE asks SET state = 'archived', closed_at = ?, version = version + 1 WHERE id = ? AND kind = 'topic' AND state = 'open'
        AND NOT EXISTS (SELECT 1 FROM ask_objects c INDEXED BY ask_objects_topic JOIN asks a ON a.id = c.ask_id WHERE c.topic_id = ? AND a.state = 'open')`,
  params: [at, id, id],
  expectChanges: 1,
});

// ─── reads ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ObjectDb {
  readonly ask_id: number;
  readonly topic_id: number | null;
  readonly body_json: string;
  readonly updated_at: string;
}

/** An object's document, by primary key. */
export const planObject = (id: number): Plan => ({
  sql: 'SELECT ask_id, topic_id, body_json, updated_at FROM ask_objects WHERE ask_id = ? LIMIT 1',
  params: [id],
});

/** The agendas on a topic, newest first (`ask_objects_topic`), each joined to its ask by primary key. */
export const planAgendasOf = (topicId: number, state: string | undefined, limit: number): Plan => ({
  sql: `SELECT a.id, a.title, a.state, a.waiting, a.urgency, a.raised_at, a.snoozed_until, o.body_json
        FROM ask_objects o INDEXED BY ask_objects_topic JOIN asks a ON a.id = o.ask_id
        WHERE o.topic_id = ?${state === undefined ? '' : ' AND a.state = ?'} ORDER BY o.ask_id DESC LIMIT ?`,
  params: state === undefined ? [topicId, limit] : [topicId, state, limit],
});

/**
 * The topics nothing keeps open, oldest first: open, with no open agenda, whose last agenda closed (or, with none
 * ever, which was last written) at or before the cutoff. `asks_topics` bounds the walk to the topics, never to every ask.
 */
export const planDueTopics = (cutoff: string, limit: number): Plan => ({
  sql: `SELECT id, due FROM (
          SELECT t.id AS id, COALESCE(
              (SELECT max(a.closed_at) FROM ask_objects c INDEXED BY ask_objects_topic JOIN asks a ON a.id = c.ask_id WHERE c.topic_id = t.id),
              o.updated_at) AS due
          FROM asks t INDEXED BY asks_topics JOIN ask_objects o ON o.ask_id = t.id
          WHERE t.state = 'open' AND t.kind = 'topic'
            AND NOT EXISTS (SELECT 1 FROM ask_objects c INDEXED BY ask_objects_topic JOIN asks a ON a.id = c.ask_id WHERE c.topic_id = t.id AND a.state = 'open')
        ) WHERE due <= ? ORDER BY due, id LIMIT ?`,
  params: [cutoff, limit],
});
