// The way back of 4869 + 4894 (florinda, 24 Dec): the union build writes, the older build starts on the same home, the union build again. Made-up values only.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
const HELD = join(HOME, 'state', 'board', 'held-lines.json');
const held = (): { text: string; sha: string } => {
  const text = existsSync(HELD) ? readFileSync(HELD, 'utf8') : '';
  return { text, sha: createHash('sha256').update(text).digest('hex').slice(0, 16) };
};
const sess = (text: string): string => (text.match(/\bmy[0-9a-z]{6}-[0-9a-f]{8}\b/) ?? [''])[0];
const lead = (name: string): string => sess(step(`start ${name}`, ['start', 'wait', '--agent', 'cc-host', '--name', name, '--detach']));
const task = (title: string, kind: string, ferret: string, approve: boolean): string => {
  const made = step(`task new ${title}`, ['task', 'new', '--title', title, '--kind', kind, '--assignee', ferret, '--ask', 'make one file', '--ask-source', 'made-up', '--project', 'wd', '--public', '--new']);
  const id = (made.match(/&?([BFIC]\d+) created/) ?? ['', ''])[1] as string;
  step('triage', ['task', 'triage', id, '--kind', 'make', '--size', 'tiny', '--risk', 'low'], 90);
  step('stage', ['task', 'stage', id, 'spec', '--reason', 'walk'], 90);
  step('spec', ['task', 'spec', id, '--file', join(U, 'plan.md')], 90);
  if (approve) step('approve', ['task', 'approve', id], 160);
  return id;
};
const state = (ferret: string): string => (F(['status', ferret]).text.match(/\b(stopped|working|idle|starting|waiting)\b/) ?? ['?'])[0];
const show = (id: string): string => F(['task', 'show', id]).text;
const stage = (id: string): string => {
  const r = fy(TREE, ['task', 'show', id, '--json'], undefined, D);
  return (/"stage":\s*"([a-z]+)"/.exec(r.out) ?? ['', `unreadable: ${(r.out + r.err).replace(/\s+/g, ' ').slice(0, 260)}`])[1] as string;
};
const agenda = async (): Promise<string> => {
  // The owner's open items with their words, as the agenda page reads them; the command's own text beside it.
  const pages = await Promise.all(['/v1/agenda/open', '/v1/agendas', '/v1/agenda/asks'].map(async route => await call('GET', route)));
  return pages.filter(each => each.status === 200).map(each => each.text).join(' ') + F(['agenda']).text;
};
const builder = (id: string): string => (F(['round', 'show', id]).text.match(/builder (my[0-9a-z]{6}-[0-9a-f]{8})/) ?? ['', ''])[1] as string;

prepWorld();
mkdirSync(D, { recursive: true });
for (const each of ['git init -q -b main', 'git config user.email t@example.invalid', 'git config user.name t', 'echo base > base.txt', 'git add base.txt', 'git commit -qm base']) execSync(each, { cwd: D });
writeFileSync(join(U, 'plan.md'), '## Goal\nMake one file.\n## Done when\n- G1: the file is there\n## Built check\n- run: test -f made.txt (proves G1)\n');
out('=== 0. the home');
await boot('union-1', UNION);
// A new home must be empty for its first start (each start has the relay off in its environment); from here on the home says it itself.
writeFileSync(join(HOME, 'config', 'connections.yaml'), 'relay:\n  - source: discovery\n    enabled: false\ntunnel:\n  enabled: false\nwebrtc:\n  enabled: false\n', { mode: 0o600 });
step('board on', ['plugin', 'on', 'board'], 90);
await down();
await boot('union-2', UNION);
step('runtime link', ['runtime', 'link', 'claude-code', '--yes', '--name', 'cc-host'], 120);
await sleep(3000);
mkdirSync(join(HOME, 'config', 'runtimes'), { recursive: true });
writeFileSync(join(HOME, 'config', 'runtimes', 'cc-rev.yaml'), 'login: claude-you\nprofile: claude-starter\nnamedByOwner: true\n');
await sleep(4000);
step('project add', ['project', 'add', D], 120);

out('=== A. the owner says yes while the ferret of the task is stopped (4869)');
const one = lead('Lead One');
const first = task('First thing', 'feature', one, false);
step('stop Lead One', ['stop', one], 120);
check('Lead One is stopped', await until('stopped', () => state(one) === 'stopped', 60), state(one));
step('approve', ['task', 'approve', first], 160);
await until('held line', () => held().text.includes(first), 45);
check('held-lines.json holds one line of that task', held().text.includes(`"${first}"`) && held().text.includes('approve'), held().text);
check('the yes started nobody', state(one) === 'stopped', state(one));
check('one item: Lead One has stopped', ((await agenda()).match(/has stopped\./g) ?? []).length >= 1, (await agenda()).slice(0, 300));

out('=== B. a loop gives up on a bug (4894)');
const two = lead('Lead Two');
const bug = task('Second thing', 'bug', two, true);
check('it is a B task', bug.startsWith('B'), bug);
step('round start', ['round', 'start', bug, '--folder', D, '--builder', 'cc-host', '--reviewer', 'cc-rev', '--lead', two], 260);
const ended: string[] = [];
for (const nth of [1, 2]) {
  const found = await until(`builder ${String(nth)}`, () => builder(bug) !== '' && !ended.includes(builder(bug)), 240);
  const id = builder(bug);
  check(`builder ${String(nth)} started`, found, found ? id : F(['round', 'show', bug]).text + show(bug).slice(-400));
  if (!found) break;
  ended.push(id);
  step(`stop builder ${String(nth)}`, ['stop', id], 120);
}
check('the loop gave up', await until('tripped', () => F(['round', 'status', bug]).text.includes('tripped'), 120), F(['round', 'status', bug]).text);
check('the bug is stalled', await until('stalled', () => stage(bug) === 'stalled', 60), stage(bug));
check('one item asks the owner', await (async () => { for (let i = 0; i < 20; i++) { if ((await agenda()).includes('Second thing stopped after round 2')) return true; await sleep(3000); } return false; })());
const three = lead('Lead Three');
const third = task('Third thing', 'feature', three, true);
check('an ordinary task is at work', stage(third) === 'work', stage(third));
const before = held();
out(`     held-lines.json ${before.sha}`);
await down();

out('=== C. the older build on the same home');
await boot('older', OLD);
check(`${first} reads`, stage(first) === 'work', stage(first));
check(`${third} reads`, stage(third) === 'work', stage(third));
const odd = F(['task', 'show', bug]);
check(`${bug} is not readable, and it is said`, odd.code !== 0, `rc=${String(odd.code)} ${odd.text}`);
out(`     fy board status: ${F(['board', 'status']).text.slice(0, 500)}`);
out(`     fy task ls: ${F(['task', 'ls']).text.slice(0, 700)}`);
await sleep(45_000);
const log = readFileSync(lastLog, 'utf8').split('\n').filter(line => /quarantin|unreadable|held-lines|\berror\b/i.test(line));
out(`     log lines about it: ${String(log.length)}`);
for (const line of [...new Set(log.map(each => each.replace(/^\S+\s*/, '').slice(0, 220)))].slice(0, 8)) out(`       ${line}`);
check('held-lines.json is untouched', held().sha === before.sha, held().sha);
check('Lead One is still stopped', state(one) === 'stopped', state(one));
await down();

out('=== D. the union build again');
await boot('union-3', UNION);
check(`${bug} reads again and is still stalled`, stage(bug) === 'stalled', stage(bug));
check(`${first} and ${third} read`, stage(first) === 'work' && stage(third) === 'work', `${stage(first)} ${stage(third)}`);
check('its item is still open', (await agenda()).includes('Second thing stopped after round 2'));
check('the words still wait', held().text.includes(`"${first}"`), held().text.slice(0, 200));
step('resume Lead One', ['resume', one], 160);
check('Lead One got the yes and nothing waits any more', await until('told', () => !held().text.includes(`"${first}"`), 90), held().text.slice(0, 260));
await down();
out(bad === 0 ? 'WAYBACK GREEN' : `WAYBACK RED ${String(bad)}`);
process.exit(bad === 0 ? 0 : 1);
