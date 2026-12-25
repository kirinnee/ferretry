import { execSync } from "node:child_process"; import { spawn } from "node:child_process";
// PR 4804 walk (rows 1-8 by command). Made-up sign-ins only; the company is company.ts in this network space.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { HOME, USER_HOME, PROJ, U, call, fy, prepWorld, run, say, sleep, startDaemon, stopDaemon, envFor } from './lib.ts';

const TREE = process.env.UT_TREE_KEY as string;
const out = (s: string): void => console.log(s);
const FYV = (args: string[], input?: string): { code: number; text: string } => { const r = fy(TREE, args, input); return { code: r.code, text: (r.out + r.err).replace(/\s+/g, ' ').trim() }; };
prepWorld();
let up = await startDaemon('o1', TREE); out(`daemon ready=${up.ready} on home ${HOME}`); if (!up.ready) process.exit(2);
const raw = fy(TREE, ['agenda', '--json']).out; const j = JSON.parse(raw) as { sessions: { sessionId: string; items: Record<string, unknown>[] }[] };
const items = j.sessions.flatMap(s => s.items);
out('  item keys: ' + Object.keys(items[0] ?? {}).join(','));
out('  raw item 1: ' + JSON.stringify(items[0]).slice(0, 900));
const keysOf = (k: string): string => { const m = new Map<string, number>(); for (const i of items) m.set(JSON.stringify(i[k]), (m.get(JSON.stringify(i[k])) ?? 0) + 1); return [...m].map(([x, n]) => x.slice(0, 40) + '=' + n).join(' '); };
for (const k of Object.keys(items[0] ?? {})) if (!['id', 'subject', 'why', 'waitingSince', 'howToResolve', 'sourceRef'].includes(k)) out(`  field ${k}: ${keysOf(k)}`);
out('  agenda --help: ' + FYV(['agenda', '--help']).text.slice(0, 3500));
out('  agenda ls --help? ' + FYV(['agenda', 'answer', '--help']).text.slice(0, 700));
out('  task stage --help: ' + FYV(['task', 'stage', '--help']).text.slice(0, 500));
out('  task note --help: ' + FYV(['task', 'note', '--help']).text.slice(0, 500));
out('  task show B1 --yaml: ' + FYV(['task', 'show', 'B1', '--yaml']).text.slice(0, 900));
out('  agenda --help (done list?) : ' + FYV(['agenda', 'done', '--help']).text.slice(0, 500));
out('W71 DONE');
