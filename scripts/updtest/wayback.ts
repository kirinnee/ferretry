// The way back of UL (florinda, 25 Dec): the new build keeps words, the older build opens that home, the new build again. Made-up values only.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { call, fy, HOME, prepWorld, sleep, startDaemon, stopDaemon, U } from './lib.ts';

const TREE = process.env.UT_TREE_KEY as string;
const UNION = process.env.UT_CBIN as string;
const OLD = process.env.UT_OLD as string;
const D = join(U, 'wd');
const out = (line: string): void => console.log(line);
let bad = 0;
const check = (what: string, ok: boolean, seen = ''): void => {
  if (!ok) bad += 1;
  out(`${ok ? 'OK  ' : 'RED '} ${what}${seen === '' ? '' : ` :: ${seen.slice(0, 420)}`}`);
};
const F = (args: string[]): { code: number; text: string } => {
  const r = fy(TREE, args, undefined, D);
  return { code: r.code, text: (r.out + r.err).replace(/\s+/g, ' ').trim() };
};
const step = (label: string, args: string[], max = 260): string => {
  const r = F(args);
  out(`     ${label}: rc=${r.code} ${r.text.slice(0, max)}`);
  if (r.code !== 0) bad += 1;
  return r.text;
};
const until = async (what: string, look: () => boolean, seconds: number): Promise<boolean> => {
  for (let at = 0; at < seconds; at += 3) {
    if (look()) return true;
    await sleep(3000);
  }
  out(`     waited ${seconds} s for: ${what}`);
  return look();
};
const boot = async (tag: string, build: string): Promise<void> => {
  process.env.UT_CBIN = build;
  const up = await startDaemon(tag, TREE);
  check(`${tag}: the daemon starts (${readFileSync(join(build, 'BUILT-FROM-SHA'), 'utf8').trim().slice(0, 10)})`, up.ready, up.ready ? '' : readFileSync(up.log, 'utf8').slice(-900));
  if (!up.ready) {
    out(`WAYBACK RED ${String(bad)}`);
    process.exit(1);
  }
  lastLog = up.log;
  await sleep(6000);
};
let lastLog = '';
const down = async (): Promise<void> => check('the daemon stops', (await stopDaemon('SIGTERM')).exited);
const sess = (text: string): string => (text.match(/\bmy[0-9a-z]{6}-[0-9a-f]{8}\b/) ?? [''])[0];
const lead = (name: string): string => sess(step(`start ${name}`, ['start', 'wait', '--agent', 'cc-host', '--name', name, '--detach']));
const task = (title: string, kind: string, ferret: string, approve: boolean): string => {
  const made = step(`task new ${title}`, ['task', 'new', '--title', title, '--kind', kind, '--assignee', ferret, '--ask', 'make one file', '--ask-source', 'made-up', '--project', 'wd', '--public', '--new']);
  const id = (made.match(/&?([BFIC]\d+) created/) ?? ['', ''])[1] as string;
  step('triage', ['task', 'triage', id, '--kind', 'make', '--size', 'tiny', '--risk', 'low', '--loop', 'no', '--loop-why', 'easy to undo'], 300);
  step('stage', ['task', 'stage', id, 'spec', '--reason', 'walk'], 90);
  step('spec', ['task', 'spec', id, '--file', join(U, 'plan.md')], 700);
  if (approve) step('approve', ['task', 'approve', id], 160);
  return id;
};
const state = (ferret: string): string => (F(['status', ferret]).text.match(/\b(stopped|working|idle|starting|waiting)\b/) ?? ['?'])[0];
const show = (id: string): string => F(['task', 'show', id]).text;
const stage = (id: string): string => {
  const r = fy(TREE, ['task', 'show', id, '--json'], undefined, D);
  return (/"stage":\s*"([a-z]+)"/.exec(r.out) ?? ['', `unreadable: ${(r.out + r.err).replace(/\s+/g, ' ').slice(0, 260)}`])[1] as string;
};
const known: string[] = [];
const agenda = async (): Promise<string> => {
  // The owner's open items with their words, as the agenda page reads them; the command's own text beside it.
  const pages = await Promise.all(['/v1/agenda/open', '/v1/agenda/asks', ...known.map(id => `/v1/agendas/${id}`)].map(async route => await call('GET', route)));
  return pages.filter(each => each.status === 200).map(each => each.text).join(' ') + F(['agenda']).text;
};
const WORDS = join(HOME, 'state', 'ul', 'words');
const file = (id: string): string => join(WORDS, `item-${id}.json`);
const print = (path: string): string => (existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16) : 'absent');
const logClean = (what: string): void => {
  const lines = readFileSync(lastLog, 'utf8').split('\n').filter(line => /"level":(50|60)|\berror\b|\bfatal\b/i.test(line) && /\bul\b|state\/ul|unknown plugin/i.test(line));
  check(what, lines.length === 0, lines.slice(0, 3).join(' | '));
};
prepWorld();
mkdirSync(D, { recursive: true });
for (const each of ['git init -q -b main', 'git config user.email t@example.invalid', 'git config user.name t', 'echo base > base.txt', 'git add base.txt', 'git commit -qm base']) execSync(each, { cwd: D });
writeFileSync(join(U, 'plan.md'), '## Goal\nMake one file on the NAS.\n## Done when\n- G1: the file is there\n## Built check\n- run: test -f made.txt (proves G1)\n## Fits with the open work\nnothing fits: made up for a walk\n');
out('=== 0. the home');
await boot('new-1', UNION);
writeFileSync(join(HOME, 'config', 'connections.yaml'), 'relay:\n  - source: discovery\n    enabled: false\ntunnel:\n  enabled: false\nwebrtc:\n  enabled: false\n', { mode: 0o600 });
step('board on', ['plugin', 'on', 'board'], 90);
await down();
await boot('new-2', UNION);
step('runtime link', ['runtime', 'link', 'claude-code', '--yes', '--name', 'cc-host'], 120);
await sleep(4000);
step('project add', ['project', 'add', D], 120);
const one = lead('Lead One');
const items: string[] = [];
for (const title of ['First thing', 'Second thing']) {
  task(title, 'feature', one, false);
  await until(`the item of ${title}`, () => F(['agenda']).code === 0, 5);
}
for (let tries = 0; tries < 20 && items.length < 2; tries += 1) {
  const text = await agenda();
  for (const [, id] of text.matchAll(/"id":"(A\d+)"/g)) if (!items.includes(id as string)) items.push(id as string);
  await sleep(2000);
}
check('two items wait', items.length >= 2, items.join(' '));
const [a, b] = items as [string, string];
known.push(a, b);
out('=== A. the new build keeps words');
step('ul set', ['ul', 'set', a, 'NAS|home disk=The disk at home', 'bed=A strip of earth']);
step('ul set', ['ul', 'set', b, 'NAS=Another meaning']);
const said = step('ul', ['ul', 'show', a]);
check('fy ul prints both', said.includes('The disk at home') && said.includes('A strip of earth'), said);
const kept = [print(file(a)), print(file(b))];
check('one file for each item, 0600', kept.every(each => each !== 'absent') && (statSync(file(a)).mode & 0o777) === 0o600, `${kept.join(' ')} ${(statSync(file(a)).mode & 0o777).toString(8)}`);
step('switch off', ['plugin', 'off', 'ul'], 120);
await down();
await boot("new-off", UNION);
check('off: the words are not served', F(['ul', 'show', a]).code !== 0, F(['ul', 'show', a]).text);
const agendaOff = (await call('GET', `/v1/agendas/${a}`)).status;
check('off: the agenda is served', agendaOff === 200, String(agendaOff));
step('switch on', ['plugin', 'on', 'ul'], 120);
await down();
await boot('new-3', UNION);
check('on again: the same words', F(['ul', 'show', a]).text.includes('The disk at home'), F(['ul', 'show', a]).text);
const listBefore = (await call('GET', `/v1/agendas/${a}`)).text.length;
await down();

out('=== B. the older build opens that home');
await boot('old-1', OLD);
const listed = await agenda();
check('it serves both items', listed.includes(`"${a}"`) && listed.includes(`"${b}"`), `${listed.length} against ${listBefore}`);
check('it has no words command', F(['ul', 'show', a]).code !== 0, F(['ul', 'show', a]).text);
step('it still answers an item', ['task', 'approve', 'F1'], 160);
logClean('its log says nothing wrong about ul');
await sleep(3000);
await down();
check('both files are byte for byte as they were', print(file(a)) === kept[0] && print(file(b)) === kept[1], `${print(file(a))} ${print(file(b))}`);

out('=== C. the new build again');
await boot('new-4', UNION);
check('the words are read', F(['ul', 'show', a]).text.includes('The disk at home') && F(['ul', 'show', b]).text.includes('Another meaning'));
await down();
writeFileSync(file(a), '{ cut off', { mode: 0o600 });
await boot('new-5', UNION);
const hurt = await call('GET', `/v1/ul/words/item/${a}`);
check('a damaged file is refused, never none', hurt.status === 503, `${hurt.status} ${hurt.text}`);
check('a word written there is refused too', F(['ul', 'set', a, 'x=y']).code !== 0, F(['ul', 'set', a, 'x=y']).text);
check('and the file stays', readFileSync(file(a), 'utf8') === '{ cut off');
check('the other item has its words', F(['ul', 'show', b]).text.includes('Another meaning'));
check('the agenda is served', (await call('GET', `/v1/agendas/${a}`)).status === 200);
await down();
out(bad === 0 ? 'WAYBACK GREEN' : `WAYBACK RED ${String(bad)}`);
process.exit(bad === 0 ? 0 : 1);
