#!/usr/bin/env bun
// Per-store facts of a SNAPSHOT of a data folder (never of a live one): a copy made with the daemon stopped.
//   stores.ts <folder> [<folder2> ...]   prints one table: store | kind | format-or-user_version | meta rows | size
//   stores.ts --compare <A> <B>          prints, per store, what changed between two snapshots
// JSON documents: the top-level `format` key. JSONL: the first line's `format`. SQLite: PRAGMA user_version and the meta table.
import { Database } from 'bun:sqlite';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Row {
  readonly store: string;
  readonly kind: string;
  readonly format: string;
  readonly meta: string;
  readonly size: number;
}

function walk(root: string, dir = root, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) walk(root, path, out);
    else if (stat.isFile()) out.push(path.slice(root.length + 1));
  }
  return out;
}

function sqliteFacts(path: string): { format: string; meta: string } {
  try {
    const db = new Database(path, { readonly: true });
    const userVersion = (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
    let meta = '';
    try {
      const rows = db.query("SELECT key, value FROM meta WHERE key IN ('schema_hash', 'format', 'upgrade_cursor')").all() as { key: string; value: unknown }[];
      meta = rows.map(r => `${r.key}=${String(r.value).slice(0, 14)}`).join(' ');
    } catch {
      meta = '(no meta table)';
    }
    const tables = (db.query("SELECT count(*) AS n FROM sqlite_master WHERE type='table'").get() as { n: number }).n;
    db.close();
    return { format: `user_version ${userVersion}, ${tables} tables`, meta };
  } catch (error) {
    return { format: `UNREADABLE: ${(error as Error).message.slice(0, 60)}`, meta: '' };
  }
}

export function read(folder: string): Row[] {
  const rows: Row[] = [];
  for (const rel of walk(join(folder, 'state'), join(folder, 'state'))) {
    const abs = join(folder, 'state', rel);
    const size = lstatSync(abs).size;
    const store = `state/${rel}`;
    if (/\.sqlite$|\.db$/u.test(rel)) {
      rows.push({ store, kind: 'sqlite', ...sqliteFacts(abs), size });
    } else if (rel.endsWith('.json')) {
      let format = '(no format key)';
      try {
        const j = JSON.parse(readFileSync(abs, 'utf8')) as { format?: unknown };
        if (j !== null && typeof j === 'object' && 'format' in j) format = `format ${String(j.format)}`;
      } catch {
        format = 'NOT JSON';
      }
      rows.push({ store, kind: 'json', format, meta: '', size });
    } else if (rel.endsWith('.jsonl')) {
      let format = '(no format line)';
      try {
        const first = readFileSync(abs, 'utf8').split('\n')[0] ?? '';
        const j = JSON.parse(first) as { format?: unknown };
        if (j.format !== undefined) format = `format ${String(j.format)}`;
      } catch {
        format = '(first line has no format)';
      }
      rows.push({ store, kind: 'jsonl', format, meta: '', size });
    }
  }
  return rows;
}

const args = process.argv.slice(2);
if (args[0] === '--compare') {
  const A = new Map(read(args[1] ?? '').map(r => [r.store, r]));
  const B = new Map(read(args[2] ?? '').map(r => [r.store, r]));
  console.log('store | kind | before | after | verdict');
  const tally = { same: 0, changed: 0, added: 0, gone: 0 };
  for (const key of [...new Set([...A.keys(), ...B.keys()])].sort()) {
    const x = A.get(key);
    const y = B.get(key);
    if (x === undefined) tally.added += 1;
    else if (y === undefined) tally.gone += 1;
    else if (x.format === y.format && x.meta === y.meta) tally.same += 1;
    else tally.changed += 1;
  }
  console.log(`TOTAL ${A.size} stores before, ${B.size} after: ${tally.same} same format/schema, ${tally.changed} CHANGED, ${tally.added} new, ${tally.gone} gone`);
  for (const key of [...new Set([...A.keys(), ...B.keys()])].sort()) {
    const a = A.get(key);
    const b = B.get(key);
    const same = a?.format === b?.format && a?.meta === b?.meta;
    const verdict = a === undefined ? 'NEW store' : b === undefined ? 'GONE' : same ? 'same format' : 'FORMAT/SCHEMA CHANGED';
    if (verdict === 'same format' && process.env.UT_ALL !== '1') continue;
    console.log(`${key} | ${(a ?? b)?.kind} | ${a?.format ?? '-'} ${a?.meta ?? ''} | ${b?.format ?? '-'} ${b?.meta ?? ''} | ${verdict}`);
  }
} else {
  for (const folder of args) {
    if (!existsSync(folder)) continue;
    console.log(`## ${folder}`);
    for (const r of read(folder)) console.log(`${r.store} | ${r.kind} | ${r.format} | ${r.meta} | ${r.size}B`);
  }
}
