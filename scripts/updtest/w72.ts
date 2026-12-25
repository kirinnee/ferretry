import { execSync } from "node:child_process"; import { spawn } from "node:child_process";
// PR 4804 walk (rows 1-8 by command). Made-up sign-ins only; the company is company.ts in this network space.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { HOME, USER_HOME, PROJ, U, call, fy, prepWorld, run, say, sleep, startDaemon, stopDaemon, envFor } from './lib.ts';

const TREE = process.env.UT_TREE_KEY as string;
const out = (s: string): void => console.log(s);
const FYV = (args: string[], input?: string): { code: number; text: string } => { const r = fy(TREE, args, input); return { code: r.code, text: (r.out + r.err).replace(/\s+/g, ' ').trim() }; };
const OLD_CBIN = process.env.UT_OLD_CBIN as string; const NEW_CBIN = process.env.UT_CBIN as string;
const snap = (label: string): { open: string[]; hist: number; b1: string } => {
  const SESS = (globalThis as unknown as { __sess?: string }).__sess ?? ''; const sa = SESS === '' ? [] : ['--session', SESS]; const ls = FYV(['agenda', 'ls', '--json', ...sa]); let open: string[] = []; try { const j = JSON.parse(fy(TREE, ['agenda', 'ls', '--json', ...sa]).out) as { sessions?: { items: { id: string }[] }[]; items?: { id: string }[] }; open = (j.sessions ?? [{ items: j.items ?? [] }]).flatMap(s => s.items.map(i => i.id)); } catch { /* text */ }
  const hist = FYV(['agenda', 'history', ...sa]).text; const histIds = [...new Set(hist.match(/\bA\d+\b/g) ?? [])];
  const b1 = FYV(['task', 'show', 'B1']).text; const b1y = FYV(['task', 'show', 'B1', '--yaml']).text;
  const stage = (b1y.match(/\bstage:\s*(\w+)/) ?? ['', '?'])[1]; const lane = (b1.match(/lane (\w+)/) ?? ['', '?'])[1]; const notes = (b1.match(/\b\d+ 20\d\d-\d\d-\d\dT/g) ?? []).length; (globalThis as unknown as { __hist?: string }).__hist = b1.slice(b1.indexOf('History')).slice(0, 900);
  out(`  [${label}] agenda ls: rc=${ls.code} open=${open.length} ids ${open.sort().join(' ')} | history distinct ids ${histIds.length}: ${histIds.sort().join(' ')} | B1 stage=${stage} lane=${lane} notes/events=${notes} | board: ${FYV(['board', '--project', 'all']).text.slice(0, 160)}`);
  return { open, hist: histIds.length, b1: `${stage}/${lane}/${notes}` };
};
prepWorld();
// ---- phase OLD
process.env.UT_CBIN = OLD_CBIN;
let up = await startDaemon('o1', TREE); out(`OLD daemon ready=${up.ready} home ${HOME}`); if (!up.ready) process.exit(2);
out('=== under OLD 0cea: states');
const raw = JSON.parse(fy(TREE, ['agenda', '--json']).out) as { sessions: { sessionId: string; items: { id: string; kind?: string }[] }[] };
(globalThis as unknown as { __sess?: string }).__sess = raw.sessions[0]?.sessionId;
const before = snap('OLD before'); void before;
const its = raw.sessions.flatMap(s => s.items); const SESSID = raw.sessions[0]?.sessionId ?? '';
const perm = its.find(i => i.kind === 'permission'); const choice = its.find(i => i.kind === 'choice');
if (perm) out('  answer permission ' + perm.id + ': ' + FYV(['agenda', 'done', perm.id, '--approve', '--note', 'made-up yes under OLD', '--session', SESSID]).text.slice(0, 200));
if (choice) out('  answer choice ' + choice.id + ': ' + FYV(['agenda', 'done', choice.id, '--note', 'made-up answer under OLD', '--session', SESSID]).text.slice(0, 200));
out('  card B1 triage: ' + FYV(['task', 'triage', 'B1', '--kind', 'make', '--size', 'tiny', '--risk', 'low']).text.slice(0, 160));
out('  card B1 -> work: ' + FYV(['task', 'stage', 'B1', 'work', '--reason', 'moved under OLD, made up']).text.slice(0, 200));
out('  card B1 note: ' + FYV(['task', 'note', 'B1', 'a made-up note written under OLD']).text.slice(0, 200));
const afterOld = snap('OLD after my acts');
await stopDaemon('SIGTERM'); await sleep(2000);
// ---- phase NEW (same home)
process.env.UT_CBIN = NEW_CBIN;
up = await startDaemon('n1', TREE); out(`NEW (S/T) daemon ready=${up.ready}`); if (!up.ready) process.exit(2);
out('=== after the update on the same home');
const afterNew = snap('NEW');
out(`  SAME open ids? ${JSON.stringify(afterOld.open) === JSON.stringify(afterNew.open)} (OLD ${afterOld.open.length} vs NEW ${afterNew.open.length}); history OLD ${afterOld.hist} vs NEW ${afterNew.hist}; B1 OLD ${afterOld.b1} vs NEW ${afterNew.b1}`);
if (perm) out('  ' + perm.id + ' show: ' + FYV(['agenda', 'show', perm.id, '--session', SESSID]).text.slice(0, 260));
out('  B1 history now: ' + (globalThis as unknown as { __hist?: string }).__hist);
await stopDaemon('SIGTERM');
out('W72 DONE');
