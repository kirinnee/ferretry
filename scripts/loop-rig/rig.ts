/** A real daemon from this checkout, real Claude Code, a made-up model: one task on the rebuild loop from its start to its pass. */
import { rmSync, mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { bootRealDaemon } from '../../packages/cli/tests/integration/support/real-daemon.ts';

const [wrapper, out] = process.argv.slice(2) as [string, string];
const ROOT = process.cwd();
const T0 = Date.now();
const log = (...words: unknown[]): void => {
  const line = `${new Date().toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles' })} [${((Date.now() - T0) / 1000).toFixed(0).padStart(4)}s] ${words.map(w => (typeof w === 'string' ? w : JSON.stringify(w))).join(' ')}`;
  console.log(line);
};
const sh = (cwd: string, ...cmd: string[]): string => {
  const done = Bun.spawnSync(cmd, { cwd, env: { ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.invalid', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.invalid' } });
  return `${done.stdout.toString()}${done.stderr.toString()}`.trim();
};
/** `computer`: the terminals die with the daemon, as in a restart of the whole machine. */
const COMPUTER = process.env.RIG_RESTART === 'computer';
const bin = join(out, 'bin');
mkdirSync(bin, { recursive: true });
writeFileSync(join(bin, 'fy'), `#!/bin/sh\nexec '${process.execPath}' '${ROOT}/packages/cli/bin/fy.ts' "$@"\n`, { mode: 0o755 });
writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec '${wrapper}' "$@"\n`, { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;

const daemon = await bootRealDaemon([{ id: 'fx-lead', mode: 'interactive' }], {
  'config/harness-claude-code.yaml': `binary: ${join(bin, 'claude')}\npermissionMode: auto\nchannels: false\n`,
  'config/logins/rig.yaml': 'harness: claude-code\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: ${secret:RIG_TOKEN}\n',
  'config/instructions/rig.yaml': 'text: |\n  Be brief.\n',
  'config/runtimes.yaml': `defaultRuntime: rig\nautoResume: ${String(COMPUTER)}\n`,
  'config/connections.yaml': 'relay:\n  - source: discovery\n    enabled: false\n',
  // The stories of three failed rounds run on settings nobody touched: no file at all.
  ...((process.env.RIG_STORY ?? '') === '' ? { 'config/loops.yaml': 'build:\n  rounds: 4\n  makers: 1\n' } : {}),
}, { workOn: 'work: on\nplugins:\n  loops: on\n', restartable: true, preload: join(import.meta.dir, 'hold.ts') });
const home = daemon.home;
log('daemon up', home);
const fy = async (who: string, ...args: string[]) => {
  const ran = await daemon.fy(who, args);
  log(`$ fy ${args.join(' ').slice(0, 200)} -> ${ran.code} ${(ran.out + ran.err).trim().slice(0, 700)}`);
  return ran;
};
const api = async (method: string, path: string, body?: unknown) => {
  const done = await daemon.call(method, path, body);
  log(`${method} ${path} -> ${done.status} ${done.text.slice(0, 200)}`);
  return done;
};
const confirm = async (): Promise<void> => {
  const { pending = [] } = JSON.parse((await daemon.call('GET', '/v1/config/status')).text) as { pending?: { path: string; etag: string }[] };
  for (const held of pending) await api('POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
};
const STORY = process.env.RIG_STORY ?? '';
const clock = (): string => new Date().toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles' });
/** The seats in the order the model was given them, one readable line each. */
const seats: string[] = [];
const showSeats = (): readonly string[] => {
  const lines = readFileSync(process.env.RIG_LOG as string, { encoding: 'utf8', flag: 'a+' }).split('\n').filter(line => line.includes('"note":"plays'));
  const all = lines.map(line => JSON.parse(line) as { t: string; who: string; seat: string }).filter(each => each.seat !== '');
  const fresh = all.slice(seats.length);
  for (const each of fresh) {
    const [round, ...role] = each.seat.split(' ');
    seats.push(`${round} ${role.join(' ').replace(/ \(seat .*/u, '')}`);
    console.log(`LOOP ${new Date(each.t).toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles' })} Pacific  round ${round}: ${role.join(' ')} starts (${each.who})`);
  }
  return fresh.map(each => each.seat);
};
/** What every screen says now, word for word. */
const screens = async (id: string, when: string): Promise<string> => {
  let all = '';
  for (const [who, ...args] of [['fx-lead', 'round', 'show', id], ['fx-lead', 'round', 'status', id], ['owner', 'task', 'show', id], ['fx-lead', 'agenda', 'all']] as [string, ...string[]][]) {
    const ran = await daemon.fy(who, args);
    console.log(`SCREEN ${clock()} Pacific, ${when}: fy ${args.join(' ')} (exit ${ran.code})\n${(ran.out + ran.err).trim().slice(0, 6000)}\nEND SCREEN`);
    all += ran.out;
  }
  const items = (await daemon.call('GET', '/v1/agenda/asks')).text;
  console.log(`SCREEN ${clock()} Pacific, ${when}: the items on the owner's agenda\n${items.slice(0, 5000)}\nEND SCREEN`);
  all += items;
  const db = sh(home, 'find', home, '-name', 'loops.sqlite').split('\n')[0] ?? '';
  const rows = existsSync(db) ? new Database(db, { readonly: true }).query('SELECT * FROM round_outbox ORDER BY rowid').all() : [`no database at ${db}`];
  console.log(`SCREEN ${clock()} Pacific, ${when}: what the lead was sent\n${rows.map(row => JSON.stringify(row)).join('\n').slice(0, 9000)}\nEND SCREEN`);
  return `${all}\n${JSON.stringify(rows)}`;
};
const HOLD = join(import.meta.dir, 'HOLD');
const seen = { waited: false, restarted: false, same: true, broughtBackBy: 'nobody' };
/** The ferrets that were given round 2's build, the first one first. */
const builders = (): string[] => [
  ...new Set(
    readFileSync(process.env.RIG_LOG as string, { encoding: 'utf8', flag: 'a+' })
      .split('\n')
      .filter(line => line.includes('plays: ls; sleep 45'))
      .map(line => (JSON.parse(line) as { who: string }).who),
  ),
];
type Standing = { state?: string; stateAt?: string; cause?: { kind?: string } };
const standing = async (ferret: string): Promise<Standing> => {
  const answer = await daemon.call('GET', `/v1/ferrets/${ferret}`).catch(() => undefined);
  if (answer?.status !== 200) return {};
  const body = JSON.parse(answer.text) as Standing & { ferret?: Standing };
  return body.ferret ?? body;
};
/**
 * The builder whose terminal died with the machine: does the boot bring it back by itself (it owes that only to one that was at work), or
 * is it left lying? After a minute the lead resumes it by the ordinary call, so what is measured is whether the loop WAITS for it.
 */
const told = (path: string): string => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return 'none';
  }
};
/** What Ferretry's own resume pass wrote down, and the last lines of the ferret's journal. */
const report = (): string =>
  `RESUME REPORT ${told(join(home, 'state/ferrets/auto-resume-summary.json')).trim()} STILL OWED ${told(join(home, 'state/ferrets/auto-resume.json')).trim()}`;
const journal = (ferret: string): string => told(join(home, 'state/ferrets', ferret, 'history.jsonl')).trim().split('\n').slice(-8).join('\n');
const bringBack = async (ferret: string, downAt: number): Promise<void> => {
  let said = '';
  let lay = false;
  let up = 0;
  for (let second = 0; second < 60; second += 1) {
    const { state, stateAt, cause } = await standing(ferret);
    const now = `${state ?? 'not readable'} ${cause?.kind ?? ''}`.trim();
    if (now !== said || second === 5) log(report(), '\n' + journal(ferret));
    if (now !== said) log('BUILDER', ferret, now, stateAt ?? '', 'builders of round 2:', builders());
    said = now;
    if (state === 'stopped') lay = true;
    // A state from before the end is only not settled yet, and one just after the start may still turn: five seconds in a row count.
    up = state !== undefined && state !== 'stopped' && (lay || Date.parse(stateAt ?? '') > downAt) ? up + 1 : 0;
    if (up === 5) {
      seen.broughtBackBy = 'the boot';
      log('BROUGHT BACK by the boot, after s:', second);
      return;
    }
    await Bun.sleep(1000);
  }
  const last = await standing(ferret);
  if (last.state !== 'stopped' || last.cause?.kind !== 'terminal_gone' || builders().length > 1) {
    log('NOT resumed by the rig: the loop has gone on without it, or it is not lying there', last, builders());
    return;
  }
  for (const who of ['fx-lead', 'owner']) {
    const resumed = await fy(who, 'resume', ferret, 'The computer restarted. Go on with your task.');
    seen.broughtBackBy = resumed.code === 0 ? `the resume call (${who})` : 'nobody: the resume call was refused';
    if (resumed.code === 0) break;
  }
  log('BROUGHT BACK by', seen.broughtBackBy);
};
let code = 1;
type Line = { t: string; who: string; note: string; last: string };
const modelLines = (): Line[] => readFileSync(process.env.RIG_LOG as string, { encoding: 'utf8', flag: 'a+' }).split('\n').filter(Boolean).map(l => JSON.parse(l) as Line);
/** The OWNER presses Stop on a builder at work with unsaved files: once in round 1, once in round 2. Everything is written down with its time. */
const ownerStops = async (): Promise<never> => {
  const own = join(home, '..', 'the-lead');
  const repo = join(own, 'project');
  mkdirSync(repo, { recursive: true });
  sh(repo, 'git', 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'read.me'), 'a project\n');
  sh(repo, 'git', 'add', '.'); sh(repo, 'git', 'commit', '-q', '-m', 'base');
  const picture = (): string => [sh(repo, 'git', 'status', '--porcelain', '--ignored'), sh(repo, 'git', 'rev-parse', 'HEAD'), readdirSync(repo).join()].join('|');
  const before = picture();
  const go = join(own, 'go.sh');
  const born = await fy('owner', 'new', '--mode', 'interactive', '--runtime', 'rig', '--name', 'The Lead', '--cwd', own, '--allow-scratch', '--json', `Please wait for the file ${go} and run it.`);
  const lead = /"(?:id|ferret)":\s*"([a-z0-9]+-[a-z0-9-]+)"/u.exec(born.out)?.[1];
  if (lead === undefined) throw new Error('no lead was started');
  const made = await fy('owner', 'task', 'new', 'Say hello', '--kind', 'feature', '--ask', 'Greet the reader.', '--ask-source', 'https://example.test/1', '--assignee', lead, '--json');
  const id = (made.json as { task: { id: string } }).task.id;
  await fy('owner', 'task', 'triage', id, '--kind', 'make', '--size', 'small', '--risk', 'low', '--loop', 'yes', '--loop-why', 'a wrong greeting hurts');
  await fy('owner', 'task', 'stage', id, 'spec', '--reason', 'triaged');
  const plan = join(out, 'plan.md');
  writeFileSync(plan, readFileSync(join(import.meta.dir, 'plan.md'), 'utf8'));
  await fy('owner', 'task', 'spec', id, '--file', plan);
  await fy('owner', 'task', 'approve', id);
  writeFileSync(go, `fy round start ${id} --folder ${repo} --builder rig --reviewer rig-review\n`);
  const T = (): string => new Date().toISOString().slice(11, 23);
  const say = (...words: unknown[]): void => console.log(`WHO ${clock()} (${T()}) ${words.map(w => (typeof w === 'string' ? w : JSON.stringify(w))).join(' ')}`);
  const path = (): string => sh(home, 'find', home, '-name', 'loops.sqlite').split('\n')[0] ?? '';
  const rows = <R>(sql: string): R[] => { const db = new Database(path(), { readonly: true }); try { return db.query(sql).all() as R[]; } finally { db.close(); } };
  const refs = (): string[] => sh(repo, 'git', 'for-each-ref', '--format=%(refname) %(objectname:short)', `refs/ferretry/loops/${id}`).split('\n').filter(Boolean);
  const seatsOf = (round: number): string[] => rows<{ ferret: string; slot: string }>(`SELECT ferret, slot FROM round_roles WHERE task = '${id}' AND round = ${String(round)}`).filter(r => /build|worker/u.test(r.slot)).map(r => r.ferret);
  const run = async (): Promise<{ state?: string; reason?: string }> => JSON.parse((await daemon.call('GET', `/v1/rounds/${id}/run`)).text) as { state?: string; reason?: string };
  const folderOf = (): string => sh(repo, 'git', 'worktree', 'list', '--porcelain').split('\n').filter(l => l.startsWith('worktree ')).map(l => l.slice(9)).find(p => p !== repo) ?? '';
  /** What was new since the last call, each with its time. */
  const known = { refs: new Set<string>(), out: new Set<string>(), heard: 0, builders: new Set<string>() };
  const watch = async (): Promise<void> => {
    for (const ref of refs()) if (!known.refs.has(ref)) { known.refs.add(ref); say('REF', ref); }
    for (const row of rows<{ seq: number; round: number; kind: string; message: string; sent: number; done: number }>(`SELECT * FROM round_outbox WHERE task = '${id}' ORDER BY seq`)) {
      const key = `${String(row.seq)} sent ${String(row.sent)} done ${String(row.done)}`;
      if (!known.out.has(key)) { known.out.add(key); say('OUTBOX', key, `round ${String(row.round)} ${row.kind}`, row.message); }
    }
    const lines = modelLines().filter(l => l.who === lead);
    for (const l of lines.slice(known.heard)) say('LEAD’S MODEL ASKED', l.t.slice(11, 23), l.last);
    known.heard = lines.length;
    for (const round of [1, 2, 3]) for (const b of seatsOf(round)) if (!known.builders.has(b)) { known.builders.add(b); say('BUILDER of round', round, b); }
  };
  const waitFor = async (what: string, seconds: number, yes: () => boolean | Promise<boolean>): Promise<boolean> => {
    for (let i = 0; i < seconds * 2; i += 1) { await watch(); if (await yes()) { say('SEEN', what); return true; } await Bun.sleep(500); }
    say('NOT SEEN in', seconds, 's:', what);
    return false;
  };
  const stopped: { round: number; at: string; builder: string; before: number; askedBefore: number; refsAtHearing: string[] | undefined }[] = [];
  const stopBuilder = async (round: number, first?: () => Promise<void>): Promise<void> => {
    if (!(await waitFor(`round ${String(round)}'s builder with unsaved files`, 120, () => existsSync(join(folderOf(), `half-${String(round)}.txt`))))) throw new Error('no builder with unsaved files');
    await Bun.sleep(4000);
    await first?.();
    await watch();
    const builder = seatsOf(round).at(-1) ?? '';
    say('IN THE FOLDER', sh(folderOf(), 'git', 'status', '--porcelain', '-uall').split('\n').join(' ; '));
    const entry = { round, at: T(), builder, before: known.out.size, askedBefore: modelLines().filter(l => l.who === lead).length, refsAtHearing: undefined };
    stopped.push(entry);
    const answer = await daemon.call('POST', `/v1/ferrets/${builder}/stop`, {});
    say('STOP PRESSED on', builder, 'answer', answer.status, answer.text.slice(0, 160));
  };
  const heardSince = (n: number): Line[] => modelLines().filter(l => l.who === lead).slice(n);
  if (STORY === 'lead-ended') {
    await stopBuilder(1, async () => {
      const answer = await daemon.call('POST', `/v1/ferrets/${lead}/stop`, {});
      say('THE LEAD IS STOPPED', answer.status, answer.text.slice(0, 160));
    });
    const asked = (stopped[0] as (typeof stopped)[number]).askedBefore;
    const passed = await waitFor('the loop is over without its lead', 300, async () => (await run()).state !== 'active');
    await waitFor('a word to the ended lead', 25, () => heardSince(asked).length > 0);
    const heardWhileEnded = heardSince(asked).map(l => l.last);
    const leadWhileEnded = (await standing(lead)).state;
    say('THE LEAD while the loop ran', leadWhileEnded, 'run', await run());
    await fy('owner', 'resume', lead, 'You run again. Wait for what comes.');
    await waitFor('the lead hears of the pass', 120, () => heardSince(asked).some(l => /pass/iu.test(l.last)));
    await waitFor('the line about round 1 after all', 45, () => heardSince(asked).some(l => /Round 1 was not finished/u.test(l.last)));
    const heard = heardSince(asked).map(l => l.last).filter(text => text !== '');
    const rowsNow = rows<Record<string, unknown>>(`SELECT seq, round, kind, sent, done, voided FROM round_outbox WHERE task = '${id}' ORDER BY seq`);
    say('THE LEAD’S QUEUE', (await daemon.fy('owner', ['queue', lead])).out);
    await screens(id, 'after the lead runs again');
    const verdict = {
      passed, leadWhileEnded, heardWhileEnded, state: (await run()).state, buildersOfRound2: seatsOf(2).length, rowsNow, heard,
      hearsRound1: /Round 1 was not finished/u.test(heard.join('\n')), hearsThePass: heard.filter(text => /^F1: .*pass/iu.test(text)).length,
      greeting: sh(repo, 'git', 'show', `loop/${id}:greeting.txt`), leadFolderUnchanged: picture() === before,
    };
    console.log(`VERDICT ${JSON.stringify(verdict)}`);
    code = passed && leadWhileEnded === 'stopped' && verdict.state === 'passed' && !verdict.hearsRound1 && verdict.hearsThePass === 1 && verdict.buildersOfRound2 === 1 && verdict.leadFolderUnchanged ? 0 : 1;
    throw new Error(`the story is over, exit ${String(code)}`);
  }
  await stopBuilder(1);
  const one = stopped[0] as (typeof stopped)[number];
  await waitFor('the lead is woken after stop 1', 90, () => heardSince(one.askedBefore).length > 0);
  one.refsAtHearing = refs();
  say('REFS when the lead heard it', one.refsAtHearing);
  await waitFor('round 2 has a builder at work', 120, () => existsSync(join(folderOf(), 'half-2.txt')));
  // A minute more: a second message or a second builder would come now.
  await waitFor('a second builder of round 2', 60, () => seatsOf(2).length > 1);
  const mid = { state: await run(), buildersOfRound2: seatsOf(2), alive: [] as string[] };
  for (const b of known.builders) mid.alive.push(`${b} ${(await standing(b)).state ?? '?'}`);
  say('BETWEEN', mid);
  const messages1 = heardSince(one.askedBefore).map(l => l.last).filter(text => text !== '');
  const line = messages1.find(text => text.includes('Round 1 was not finished')) ?? '';
  const named = /`(refs\/[^`]+)`/u.exec(line)?.[1] ?? 'no ref is named';
  const shown = sh(repo, 'git', 'show', '--stat', '--format=%h %s', named);
  say('THE NAME IN THE LINE', named, 'git show says:', shown);
  const inNamed = sh(repo, 'git', 'ls-tree', '-r', '--name-only', named).split('\n');
  await stopBuilder(2);
  const two = stopped[1] as (typeof stopped)[number];
  await waitFor('the run is over', 120, async () => (await run()).state !== 'active');
  await waitFor('the lead hears again', 60, () => heardSince(two.askedBefore).length > 0);
  await waitFor('a third round', 60, () => seatsOf(3).length > 0);
  const messages2 = heardSince(two.askedBefore).map(l => l.last).filter(text => text !== '');
  const after = await run();
  for (const ref of refs()) { const name = ref.split(' ')[0] ?? ''; say('HOLDS', name, sh(repo, 'git', 'ls-tree', '-r', '--name-only', name).split('\n').join(' ')); for (const f of ['half-1.txt', 'half-2.txt', 'greeting.txt', 'deep/new.txt']) { const text = sh(repo, 'git', 'show', `${name}:${f}`); if (!text.startsWith('fatal')) say('   ', f, '=', text); } }
  say('THE LEAD’S QUEUE', (await daemon.fy('owner', ['queue', lead])).out);
  await screens(id, 'after both stops');
  const holds = (text: string, file: string): string[] => refs().map(r => r.split(' ')[0] ?? '').filter(name => sh(repo, 'git', 'show', `${name}:${file}`) === text);
  const verdict = {
    stops: stopped.map(({ round, at, builder }) => `round ${String(round)} ${at} ${builder}`),
    messagesAfterStop1: messages1.length, messages1, length1: line.length,
    saysHowToEnd: line.includes(`\`fy round stop ${id}\``), cut: line.includes('…'), saysRound2: line.includes('Round 2 begins by itself'),
    named, namedHoldsAll: ['half-1.txt', 'deep/new.txt', 'greeting.txt'].every(f => inNamed.includes(f)),
    refsWhenHeard: one.refsAtHearing,
    round1KeptIn: holds('half done in round 1', 'half-1.txt'), round1DeepKeptIn: holds('deep 1', 'deep/new.txt'),
    buildersOfRound1: seatsOf(1).length, buildersOfRound2: seatsOf(2).length, buildersOfRound3: seatsOf(3).length,
    stateBetween: mid.state.state, stateAfter: after,
    messagesAfterStop2: messages2.length, messages2,
    promisesRound3: /Round 3 begins/u.test(messages2.join('\n')),
    round2KeptIn: holds('half done in round 2', 'half-2.txt'),
    leadFolderUnchanged: picture() === before,
  };
  console.log(`VERDICT ${JSON.stringify(verdict)}`);
  code = verdict.saysHowToEnd && !verdict.cut && verdict.saysRound2 && verdict.namedHoldsAll && verdict.messagesAfterStop1 === 1 && verdict.round1KeptIn.length > 0 && verdict.buildersOfRound2 === 1 && verdict.stateBetween === 'active' && after.state !== 'active' && !verdict.promisesRound3 && verdict.buildersOfRound3 === 0 && verdict.leadFolderUnchanged ? 0 : 1;
  throw new Error(`the story is over, exit ${String(code)}`);
};
/** An old loop that was at work when the update came: ended at the first start, and its lead, a real idle Claude Code, is woken with the words. */
const oldRun = async (id: string, repo: string, picture: () => string, before: string): Promise<never> => {
  const own = join(repo, '..', 'old-lead');
  mkdirSync(own);
  const born = await fy('owner', 'new', '--mode', 'interactive', '--runtime', 'rig', '--name', 'Old Lead', '--cwd', own, '--allow-scratch', '--json', 'Please start one reviewer, then wait for work.');
  const lead = /"(?:id|ferret)":\s*"([a-z0-9]+-[a-z0-9-]+)"/u.exec(born.out)?.[1];
  if (lead === undefined) throw new Error('no lead was started');
  for (let i = 0; i < 90 && !modelLines().some(l => l.who === lead && l.note.startsWith('answer')); i += 1) await Bun.sleep(1000);
  await Bun.sleep(8000);
  // Started by the lead itself: one a person started is left alone at the end, by the rule.
  const made = modelLines().find(l => l.who === lead && l.note.startsWith('answer'))?.last ?? '';
  log('THE LEAD STARTED', made);
  const reviewer = /"(?:id|ferret)":\s*"([a-z0-9]+-[a-z0-9-]+)"/u.exec(made)?.[1];
  if (reviewer === undefined) throw new Error('no reviewer was started');
  for (let i = 0; i < 90 && !modelLines().some(l => l.who === reviewer && l.note.startsWith('answer')); i += 1) await Bun.sleep(1000);
  await Bun.sleep(8000);
  const reviewerBefore = await standing(reviewer);
  log('LEAD idle', lead, JSON.stringify(await standing(lead)).slice(0, 300));
  await fy('owner', 'daemon', 'stop');
  const OLD = JSON.parse(readFileSync(join(ROOT, 'packages/plugins/loops/tests/fixtures/old-loop-rows.json'), 'utf8')) as { running: Record<string, Record<string, unknown>[]> };
  const path = sh(home, 'find', home, '-name', 'loops.sqlite').split('\n')[0] ?? '';
  const db = new Database(path);
  for (const [table, rows] of Object.entries(OLD.running)) for (const raw of rows) {
    const row = JSON.parse(JSON.stringify(raw).replaceAll('F12', id).replaceAll('fy-lead', lead).replaceAll('/work/lead', repo).replaceAll('fy-1-reviewer-0', reviewer)) as Record<string, string | number | null>;
    db.query(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
  }
  const active = db.query('SELECT state FROM round_runs WHERE task = ?').get(id);
  db.close();
  log('PLANTED an old loop at work', active);
  const cut = new Date().toISOString();
  await fy('owner', 'daemon', 'start');
  const heard = (): Line[] => modelLines().filter(l => l.t > cut);
  const words = 'took this older kind of loop away';
  let run: { state?: string; reason?: string } = {};
  for (let i = 0; i < 60; i += 1) {
    await Bun.sleep(2000);
    run = JSON.parse((await daemon.call('GET', `/v1/rounds/${id}/run`).catch(() => ({ text: '{}' }))).text) as typeof run;
    if (run.state !== undefined && run.state !== 'active' && heard().some(l => l.last.includes(words))) break;
  }
  for (const l of heard()) log('MODEL HEARD', l);
  const all = await screens(id, 'after the first start of the new program');
  const again = heard().filter(l => l.last.includes(words)).length;
  await fy('owner', 'daemon', 'restart');
  await Bun.sleep(45_000);
  const verdict = {
    reviewerBefore: reviewerBefore.state, reviewerAfter: await standing(reviewer), leadAfter: (await standing(lead)).state,
    before: active, state: run.state, reason: run.reason,
    leadWokenWithTheWords: again > 0,
    leadAskedAgainAfterASecondStart: heard().filter(l => l.last.includes(words)).length - again,
    screensSayIt: all.split(words).length - 1,
    leadFolderUnchanged: picture() === before,
  };
  log('VERDICT', verdict);
  code = verdict.reviewerBefore !== 'stopped' && verdict.reviewerAfter.state === 'stopped' && verdict.leadAfter !== 'stopped' && verdict.state === 'stopped' && verdict.leadWokenWithTheWords && verdict.leadAskedAgainAfterASecondStart === 0 && verdict.leadFolderUnchanged ? 0 : 1;
  throw new Error(`the story is over, exit ${String(code)}`);
};
try {
  // The restartable daemon wrote its own port file over ours: the relay stays off in the file too.
  const etag = (JSON.parse((await daemon.call('GET', '/v1/config/file?path=connections.yaml')).text) as { etag?: string }).etag;
  await api('PUT', '/v1/config/file', { path: 'connections.yaml', text: 'direct:\n  host: 127.0.0.1\n  port: 0\nrelay:\n  - source: discovery\n    enabled: false\n', etag });
  await api('POST', '/v1/secrets', { name: 'RIG_TOKEN', value: 'made-up-value-for-a-rig' });
  await confirm();
  await fy('owner', 'profile', 'build', 'rig', '--layer', 'instructions/rig', '--yes');
  await fy('owner', 'runtime', 'add', 'rig-review', '--login', 'rig', '--profile', 'rig', '--yes');
  await confirm();
  for (let i = 0; i < 40 && !(await daemon.fy('owner', ['runtimes'])).out.includes('rig-review'); i += 1) await Bun.sleep(1000);
  await fy('owner', 'runtimes');

  if (STORY === 'owner-stops' || STORY === 'lead-ended') await ownerStops();
  const lead = JSON.parse(readFileSync(join(home, 'state/ferrets/fx-lead/ferret.json'), 'utf8')) as { folder: string };
  const repo = join(lead.folder, 'project');
  mkdirSync(repo);
  sh(repo, 'git', 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'read.me'), 'a project\n');
  sh(repo, 'git', 'add', '.');
  sh(repo, 'git', 'commit', '-q', '-m', 'base');
  writeFileSync(join(repo, 'mine.txt'), 'the lead has this open\n');
  const picture = (): string => [sh(repo, 'git', 'status', '--porcelain', '--ignored'), sh(repo, 'git', 'rev-parse', 'HEAD'), readdirSync(repo).join()].join('|');
  const before = picture();

  const made = await fy('owner', 'task', 'new', 'Say hello', '--kind', 'feature', '--ask', 'Greet the reader.', '--ask-source', 'https://example.test/1', '--assignee', 'fx-lead', '--json');
  const id = (made.json as { task: { id: string } }).task.id;
  await fy('owner', 'task', 'triage', id, '--kind', 'make', '--size', 'small', '--risk', 'low', '--loop', 'yes', '--loop-why', 'a wrong greeting hurts');
  await fy('owner', 'task', 'stage', id, 'spec', '--reason', 'triaged');
  const plan = join(out, 'plan.md');
  const template = (await daemon.fy('owner', ['task', 'spec', '--template', 'make'])).out;
  log('template', template.length);
  writeFileSync(plan, readFileSync(join(import.meta.dir, 'plan.md'), 'utf8'));
  await fy('owner', 'task', 'spec', id, '--file', plan);
  await fy('owner', 'task', 'approve', id);
  await fy('owner', 'task', 'show', id);
  if (STORY === 'old-run') await oldRun(id, repo, picture, before);
  // The machine says it has no memory: the first builder has to stand in the real start line.
  writeFileSync(HOLD, 'x');
  await Bun.sleep(12_000);
  const started = await fy('fx-lead', 'round', 'start', id, '--folder', repo, '--builder', 'rig', '--reviewer', 'rig-review');
  if (started.code !== 0) throw new Error('the loop did not start');
  let last = '';
  let heldFor = 0;
  for (let i = 0; i < (STORY === '' ? 300 : 700); i += 1) {
    await Bun.sleep(2000);
    const run = JSON.parse((await daemon.call('GET', `/v1/rounds/${id}/run`)).text) as { state?: string; reason?: string };
    const show = (await daemon.call('GET', `/v1/rounds/${id}/loop`)).text;
    const status = (await daemon.fy('owner', ['ls'])).out.replace(/\s+/gu, ' ').slice(0, 500);
    const now = `${JSON.stringify(run).slice(0, 300)} ${show.slice(0, 1200)}`;
    for (const seat of showSeats()) if (/checkpointer|design check/u.test(seat)) await screens(id, `while the ${seat.split(' ').slice(1).join(' ')} of round ${seat.split(' ')[0]} works`);
    if (now !== last) log('NOW', now, '| status', status);
    last = now;
    if (existsSync(HOLD)) {
      heldFor += 1;
      if (/waits for memory|"waiting":"memory/u.test(status + show)) seen.waited = true;
      if ((seen.waited && heldFor > 12) || heldFor > 45) {
        rmSync(HOLD);
        log('the machine has memory again');
      }
    }
    // Round 2's builder is at work (it sleeps 45 seconds): the daemon goes away under it and comes back.
    const work = readFileSync(process.env.RIG_LOG as string, { encoding: 'utf8', flag: 'a+' });
    if (!seen.restarted && work.includes('plays: ls; sleep 45')) {
      seen.restarted = true;
      const builder = builders()[0];
      const downAt = Date.now();
      const old = (JSON.parse(readFileSync(join(home, 'run/daemon.json'), 'utf8')) as { pid: number }).pid;
      if (COMPUTER) {
        await fy('owner', 'daemon', 'stop');
        // Only the terminal server of this home, by its own socket.
        for (const socket of sh(home, 'find', home, '-name', 'tmux.sock').split('\n').filter(Boolean)) log('terminals end', socket, sh(home, 'tmux', '-S', socket, 'kill-server'));
        await fy('owner', 'daemon', 'start');
      } else await fy('owner', 'daemon', 'restart');
      for (let j = 0; j < 60; j += 1) {
        await Bun.sleep(1000);
        const up = await daemon.call('GET', '/v1/rounds/' + id + '/run').catch(() => undefined);
        if (up?.status === 200) break;
      }
      const fresh = (JSON.parse(readFileSync(join(home, 'run/daemon.json'), 'utf8')) as { pid: number }).pid;
      log('restarted', { old, fresh });
      seen.same = old === fresh;
      if (COMPUTER && builder !== undefined) await bringBack(builder, downAt);
    }
    if (picture() !== before) throw new Error(`the lead's folder changed: ${picture()}`);
    if (run.state !== undefined && run.state !== 'active') break;
  }
  await fy('owner', 'round', 'status', id);
  await fy('owner', 'task', 'show', id);
  log('branches', sh(repo, 'git', 'log', '--oneline', '--all', '--decorate'));
  log('greeting', sh(repo, 'git', 'show', `loop/${id}:greeting.txt`));
  await Bun.sleep(20_000);
  log('worktrees', sh(repo, 'git', 'worktree', 'list'));
  const lines = readFileSync(process.env.RIG_LOG as string, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { who: string; asks: number; note: string });
  if (STORY !== '') {
    showSeats();
    const all = await screens(id, 'after the end');
    const run = JSON.parse((await daemon.call('GET', `/v1/rounds/${id}/run`)).text) as { state?: string; reason?: string };
    const failed = (round: number): string[] => [`${round} builder`, `${round} reviewer`, `${round} dampener`];
    const wanted = STORY === 'three-stops' ? [...failed(1), ...failed(2), ...failed(3), '3 checkpointer'] : [...failed(1), ...failed(2), ...failed(3), '3 checkpointer', '3 design check', '4 builder', '4 reviewer', '4 dampener'];
    const why = 'It is not worth going on: a better greeting changes nothing for anybody';
    const story = {
      order: seats.join(', '),
      orderIsRight: seats.join() === wanted.join(),
      state: run.state,
      stateIsRight: run.state === (STORY === 'three-stops' ? 'tripped' : 'passed'),
      branch: sh(repo, 'git', 'log', '--oneline', `HEAD..loop/${id}`),
      greeting: sh(repo, 'git', 'show', `loop/${id}:greeting.txt`),
      wordsOfTheStop: all.split(why).length - 1,
      saysTheSameFaults: /same (faults|needs)/iu.test(all),
      folderGone: !sh(repo, 'git', 'worktree', 'list').includes('loops'),
      leadFolderUnchanged: picture() === before,
    };
    log('VERDICT', story);
    const ends = STORY === 'three-stops' ? story.wordsOfTheStop >= 4 && !story.saysTheSameFaults : story.greeting === 'hello reader' && story.branch.split('\n').length === 1;
    code = story.orderIsRight && story.stateIsRight && story.folderGone && story.leadFolderUnchanged && ends ? 0 : 1;
    throw new Error(`the story is over, exit ${code}`);
  }
  const verdict = {
    greeting: sh(repo, 'git', 'show', `loop/${id}:greeting.txt`) === 'hello reader',
    waitedInTheStartLine: seen.waited,
    wokenInTheSameConversation: lines.some(l => l.asks === 2 && l.note.includes('greeting fixed')),
    restartedInTheMiddle: seen.restarted && !seen.same,
    // Told, never judged: either way the loop must not have started another one.
    broughtBackBy: COMPUTER ? seen.broughtBackBy : 'not asked: its terminal lived on',
    firstBuilds: lines.filter(l => l.note.includes('a first greeting')).length,
    buildersOfRoundTwo: builders().length,
    oneCommit: sh(repo, 'git', 'rev-list', '--count', `HEAD..loop/${id}`),
    folderGone: !sh(repo, 'git', 'worktree', 'list').includes('loops'),
  };
  log('VERDICT', verdict);
  code = verdict.greeting && verdict.waitedInTheStartLine && verdict.wokenInTheSameConversation && verdict.restartedInTheMiddle && verdict.firstBuilds === 1 && verdict.buildersOfRoundTwo === 1 && verdict.oneCommit === '1' && verdict.folderGone ? 0 : 1;
} catch (error) {
  log(String(error).includes('the story is over') ? 'END' : 'FAILED', String(error));
} finally {
  rmSync(HOLD, { force: true });
  for (const id of existsSync(join(home, 'state/ferrets')) ? readdirSync(join(home, 'state/ferrets')) : []) {
    const record = join(home, 'state/ferrets', id, 'ferret.json');
    if (existsSync(record)) log('ferret', JSON.parse(readFileSync(record, 'utf8')));
  }
  const logs = join(home, 'logs');
  if (existsSync(logs)) for (const f of readdirSync(logs)) log('log', f, readFileSync(join(logs, f), 'utf8').split('\n').filter(l => /loops|warn|error/iu.test(l)).slice(-40).join('\n'));
  for (const f of await daemon.fy('owner', ['ls']).then(r => [r.out])) log(f.slice(0, 1500));
  await daemon.fy('owner', ['stop', 'children', 'fx-lead', '--yes']);
  await daemon.dispose();
}
process.exit(code);
