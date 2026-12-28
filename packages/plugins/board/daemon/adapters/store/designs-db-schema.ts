/**
 * The designs' tables. A list of CREATE statements that only grows at its end (`docs/upgrade-step.md`), and no CHECK on a word that may get a
 * new member: a changed CHECK would make every file that exists unreadable.
 *
 * - `designs`: one row for each version. `state` and `approver` are columns because every look at a task reads them; `body` is the rest as JSON.
 *   At most one version of a task is `waits` and at most one is `approved`.
 * - `design_parts`: which task may name and read which part. `version` is the first version of the task that named it: `NULL` is sent and named by none
 *   yet, so it is given to nobody and is cleared after a day.
 * - `design_reads`: the owner read this page of this task to its end, and which text it was then.
 * - `design_comments`: what the owner wrote beside the words of a page, numbered in each task. No row is written yet: the table is here from the first
 *   file on, because a build that does not know a table refuses the whole file, so one added later would take the designs away from a step back.
 */
export const DESIGNS_DB_SCHEMA: readonly string[] = [
  `CREATE TABLE designs (
     task TEXT NOT NULL, version INTEGER NOT NULL, state TEXT NOT NULL, approver TEXT, at TEXT NOT NULL, body TEXT NOT NULL,
     PRIMARY KEY (task, version)) WITHOUT ROWID`,
  `CREATE TABLE design_parts (
     task TEXT NOT NULL, sha TEXT NOT NULL, kind TEXT NOT NULL, type TEXT, bytes INTEGER NOT NULL, at TEXT NOT NULL,
     version INTEGER, PRIMARY KEY (task, sha)) WITHOUT ROWID`,
  `CREATE TABLE design_reads (
     task TEXT NOT NULL, page TEXT NOT NULL, sha TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (task, page)) WITHOUT ROWID`,
  `CREATE TABLE design_comments (
     task TEXT NOT NULL, number INTEGER NOT NULL, state TEXT NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL,
     PRIMARY KEY (task, number)) WITHOUT ROWID`,
  'CREATE INDEX design_parts_sha ON design_parts (sha)',
  'CREATE INDEX design_parts_loose ON design_parts (at) WHERE version IS NULL',
];
