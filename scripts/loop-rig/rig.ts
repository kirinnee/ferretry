/** A real daemon from this checkout, real Claude Code, a made-up model: one task on the rebuild loop from its start to its pass. */
import { rmSync, mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { FsForms } from '../../packages/cli/src/adapters/update/forms-look.ts';
import { compareForms, compareLooks } from '../../packages/cli/src/lib/update/forms.ts';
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
writeFileSync(join(out, 'program-now'), process.env.RIG_BEFORE ?? ROOT);
// The `fy` the ferrets type is that of the version that runs at the moment.
writeFileSync(join(bin, 'fy'), `#!/bin/sh\nexec '${process.execPath}' "$(cat '${out}/program-now')/packages/cli/bin/fy.ts" "$@"\n`, { mode: 0o755 });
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
/** Row b: the home is made by the version BEFORE, a new loop is started by the final one, then back, there again, and at last back by the copy. */
const wayBackStarted = async (): Promise<never> => {
  const BEFORE = process.env.RIG_BEFORE as string;
  const T = (): string => new Date().toISOString().slice(11, 23);
  const say = (...words: unknown[]): void => console.log(`WAY ${clock()} (${T()}) ${words.map(w => (typeof w === 'string' ? w : JSON.stringify(w))).join(' ')}`);
  const wrong: string[] = [];
  const need = (what: string, yes: boolean): void => { say(yes ? 'HOLDS' : 'DOES NOT HOLD', what); if (!yes) wrong.push(what); };
  const forms = new FsForms({ folder: 'updates', file: 'update/forms.json' });
  const own = join(home, '..', 'the-lead');
  const repo = join(own, 'project');
  mkdirSync(repo, { recursive: true });
  sh(repo, 'git', 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'read.me'), 'a project\n');
  sh(repo, 'git', 'add', '.'); sh(repo, 'git', 'commit', '-q', '-m', 'base');
  const go = join(own, 'go.sh');
  const finish = join(out, 'finish');
  const start = async (name: string, words: string, cwd: string): Promise<string> => {
    mkdirSync(cwd, { recursive: true });
    const born = await fy('owner', 'new', '--mode', 'interactive', '--runtime', 'rig', '--name', name, '--cwd', cwd, '--allow-scratch', '--json', words);
    const id = /"(?:id|ferret)":\s*"([a-z0-9]+-[a-z0-9-]+)"/u.exec(born.out)?.[1];
    if (id === undefined) throw new Error(`no ${name} was started`);
    return id;
  };
  const task = async (title: string, ask: string, lead: string): Promise<string> => {
    const made = await fy('owner', 'task', 'new', title, '--kind', 'feature', '--ask', ask, '--ask-source', `https://example.test/${title.length}`, '--assignee', lead, '--json');
    const id = (made.json as { task: { id: string } }).task.id;
    await fy('owner', 'task', 'triage', id, '--kind', 'make', '--size', 'small', '--risk', 'low', ...(readFileSync(join(out, 'program-now'), 'utf8') === BEFORE ? ['--loop', 'yes', '--loop-why', 'a wrong greeting hurts'] : []));
    await fy('owner', 'task', 'stage', id, 'spec', '--reason', 'triaged');
    const plan = join(out, 'plan.md');
    writeFileSync(plan, readFileSync(join(import.meta.dir, 'plan.md'), 'utf8'));
    const planned = await fy('owner', 'task', 'spec', id, '--file', plan);
    if (planned.code !== 0) throw new Error(`the plan of ${title} was refused: ${planned.err}`);
    return id;
  };
  // ── the version before makes the home: two living ferrets, a task whose plan waits for the owner (an item on the agenda) ──
  say('THE VERSION BEFORE RUNS', sh(BEFORE, 'git', 'rev-parse', 'HEAD'));
  const lead = await start('The Lead', `Please wait for the file ${go} and run it.`, own);
  const bystander = await start('The Bystander', 'Say hello, then wait for work.', join(home, '..', 'bystander'));
  const first = await task('Water the plants', 'The balcony dries out in summer.', 'fx-lead');
  // A home that is in use: its ferrets were written to and looked after, so those files are no news to the updater's rule.
  for (const who of ['fx-lead', bystander]) await fy('owner', 'send', who, 'Good morning.');
  for (let i = 0; i < 90 && !existsSync(join(home, 'state/ferrets/health.jsonl')); i += 1) await Bun.sleep(1000);
  await Bun.sleep(12_000);
  const asks = async (): Promise<string[]> => [...new Set([...(await daemon.call('GET', '/v1/agenda/asks')).text.matchAll(/"title":"([^"]*)"/gu)].map(m => m[1] ?? ''))].sort();
  const plain = async (): Promise<Record<string, unknown>> => ({ task: (await daemon.fy('owner', ['task', 'show', first])).out.split('History')[0]?.replaceAll(/\s+/gu, ' ').trim(), asks: await asks(), lead: (await standing(lead)).state, bystander: (await standing(bystander)).state });
  const asBefore = await plain();
  say('AS BEFORE', asBefore);
  const folder = (): string[] => (existsSync(join(home, 'state/loops')) ? (readdirSync(join(home, 'state/loops'), { recursive: true }) as string[]).sort() : ['(none)']);
  say('state/loops on the version before', folder());
  const lookBefore = await forms.look(home);
  const updater = async (when: string): Promise<string> => {
    const said = compareLooks(lookBefore.ok ? lookBefore.look : { unreadable: lookBefore.why }, await forms.look(home));
    // The rule names only the first reason it meets: here all of them, one after the other.
    const now = await forms.look(home);
    if (lookBefore.ok && now.ok) {
      const known = { ...lookBefore.look.entries };
      const reasons: string[] = [];
      for (let i = 0; i < 60; i += 1) {
        const next = compareForms({ entries: known }, now.look);
        if (next.same) break;
        reasons.push(next.reason);
        const path = Object.keys(now.look.entries).filter(p => next.reason.includes(p)).sort((a, b) => b.length - a.length)[0];
        const entry = path === undefined ? undefined : now.look.entries[path];
        if (path === undefined || entry === undefined) break;
        known[path] = entry;
      }
      say('ALL ITS REASONS', when, reasons);
    }
    const words = said.same ? 'goes back by itself' : `does NOT go back by itself; its reason, word for word: "${said.reason}"${said.unchecked ? ' (unchecked)' : ''}`;
    say('THE UPDATER’S OWN RULE', when, words);
    return words;
  };
  await daemon.halt();
  const copy = `${home}.copy`;
  say('THE COPY', sh(join(home, '..'), 'cp', '-a', home, copy) || 'made', existsSync(join(copy, 'home.json')));
  const path = join(home, 'state/loops/loops.sqlite');
  type R = Record<string, string | number | null>;
  const rows = (sql: string): R[] => { const db = new Database(path, { readonly: true }); try { return db.query(sql).all() as R[]; } finally { db.close(); } };
  const tables = (): Record<string, number> => Object.fromEntries((rows("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name") as { name: string }[]).map(({ name }) => [name, Number(rows(`SELECT count(*) AS n FROM "${name}"`)[0]?.n)]));
  {
    // The three old loops of the last walk, beside the new one.
    const OLD = JSON.parse(readFileSync(join(ROOT, 'packages/plugins/loops/tests/fixtures/old-loop-rows.json'), 'utf8')) as Record<string, Record<string, Record<string, unknown>[]>>;
    const db = new Database(path);
    for (const [kind, as, off] of [['finished', 'F901', 100], ['running', 'F902', 200], ['untold', 'F903', 300]] as [string, string, number][]) for (const [table, all] of Object.entries(OLD[kind] ?? {})) for (const raw of all) {
      const row = JSON.parse(JSON.stringify(raw).replaceAll('F12', as).replaceAll('fy-lead', 'fx-lead').replaceAll(/\b(fnd|iss)-(\d+)/gu, (_a, k: string, n: string) => `${k}-${String(Number(n) + off)}`)) as R;
      if (typeof row.seq === 'number') row.seq += off;
      db.query(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
    }
    db.query("UPDATE round_outbox SET created_at = ? WHERE task = 'F903'").run(Date.now() - 3600_000);
    db.close();
  }
  // ── the final version ──
  const to = async (root: string, name: string): Promise<void> => { writeFileSync(join(out, 'program-now'), root); await daemon.program(root); say(`${name} RUNS`, sh(root, 'git', 'rev-parse', 'HEAD')); };
  await to(ROOT, 'THE FINAL VERSION');
  await Bun.sleep(15_000);
  const wordsAtStart = await updater('right after the first start of the final version, no new loop yet');
  need('both ferrets live on over the update', (await standing(lead)).state !== 'stopped' && (await standing(bystander)).state !== 'stopped');
  const id = await task('Say hello', 'Greet the reader.', lead);
  const yes = await fy('owner', 'task', 'approve', id);
  if (yes.code !== 0) throw new Error(`the yes was refused: ${yes.err}`);
  writeFileSync(go, `fy round start ${id} --folder ${repo} --builder rig --reviewer rig-review\n`);
  const refs = (): string[] => sh(repo, 'git', 'for-each-ref', '--format=%(refname) %(objectname:short)', `refs/ferretry/loops/${id}`).split('\n').filter(Boolean);
  const builders = (round: number): string[] => rows(`SELECT ferret, slot FROM round_roles WHERE task = '${id}' AND round = ${String(round)}`).filter(r => /build|worker/u.test(String(r.slot))).map(r => String(r.ferret));
  const loopFolder = (): string => sh(repo, 'git', 'worktree', 'list', '--porcelain').split('\n').filter(l => l.startsWith('worktree ')).map(l => l.slice(9)).find(p => p !== repo) ?? '';
  const waitFor = async (what: string, seconds: number, yes: () => boolean | Promise<boolean>): Promise<boolean> => { for (let i = 0; i < seconds * 2; i += 1) { if (await yes()) { say('SEEN', what); return true; } await Bun.sleep(500); } say('NOT SEEN in', seconds, 's:', what); return false; };
  const book = join(home, 'state/loops/rebuild', `${id}.json`);
  const bookNow = (): string => (existsSync(book) ? new Bun.CryptoHasher('sha256').update(readFileSync(book)).digest('hex').slice(0, 16) : 'none');
  if (!(await waitFor('the builder of round 1 with unsaved files', 150, () => existsSync(join(loopFolder(), 'half-1.txt'))))) throw new Error('the new loop did not start');
  await Bun.sleep(3000);
  say('STOP on the builder of round 1', (await daemon.call('POST', `/v1/ferrets/${builders(1)[0] ?? ''}/stop`, {})).text);
  if (!(await waitFor('the builder of round 2 at work', 120, () => existsSync(join(loopFolder(), 'half-2.txt'))))) throw new Error('no second round');
  await waitFor('the lead heard of round 1', 60, () => modelLines().some(l => l.who === lead && l.last.includes('Round 1 was not finished')));
  await Bun.sleep(5000);
  const heard = (): Line[] => modelLines().filter(l => l.who === lead && l.last.startsWith(`${id}:`));
  const run = (): R => rows(`SELECT * FROM round_runs WHERE task = '${id}'`)[0] ?? {};
  const ferrets = (): string[] => readdirSync(join(home, 'state/ferrets')).filter(f => existsSync(join(home, 'state/ferrets', f, 'ferret.json'))).map(f => `${f} ${String((JSON.parse(readFileSync(join(home, 'state/ferrets', f, 'ferret.json'), 'utf8')) as { state: string }).state)}`).sort();
  const builder = builders(2)[0] ?? '';
  const pidOf = (ferret: string): string => sh('/', 'sh', '-c', `for p in /proc/[0-9]*; do tr '\\0' '\\n' < $p/environ 2>/dev/null | grep -qx 'FY_SESSION_ID=${ferret}' && grep -qa -- '--dangerously-skip-permissions' $p/cmdline && echo \${p#/proc/}; done | head -1`);
  const show = async (when: string): Promise<void> => {
    for (const args of [['round', 'show', id], ['round', 'status', id], ['round', 'show', 'F901'], ['round', 'show', 'F902'], ['round', 'show', 'F903']]) { const r = await daemon.fy('owner', args); say(when, `fy ${args.join(' ')}: exit ${String(r.code)}:`, (r.out + r.err).trim().replaceAll('\n', ' | ').slice(0, 420)); if (r.code !== 0 && args[1] === 'show') wrong.push(`fy ${args.join(' ')} cannot be read: ${when}`); }
    say(when, 'the app reads the run as', (await daemon.call('GET', `/v1/rounds/${id}/run`)).text.slice(0, 500));
  };
  const picture = () => ({ run: JSON.stringify(run()), roles: rows(`SELECT * FROM round_roles WHERE task = '${id}'`), rounds: rows(`SELECT * FROM rounds WHERE task = '${id}'`), book: bookNow(), refs: refs(), files: folder(), heard: heard().length, outbox: rows(`SELECT seq, round, kind, sent, done, voided FROM round_outbox WHERE task = '${id}' ORDER BY seq`), ferrets: ferrets(), builderPid: pidOf(builder), tables: tables() });
  await show('on the final version, new loop at work:');
  const wordsStarted = await updater('with the new loop at work');
  await daemon.halt();
  const left = picture();
  say('LEFT BEHIND for the version before', left);
  need('the new loop has a file of its own with a saved try', left.book !== 'none' && left.refs.some(r => r.includes('/try-1')));
  need('the builder of round 2 is alive while no daemon runs', left.builderPid !== '');
  // ── back: the version before on the home AS IT IS ──
  const cut = new Date().toISOString();
  await to(BEFORE, 'THE VERSION BEFORE');
  for (let i = 0; i < 14; i += 1) { await Bun.sleep(5000); const now = JSON.stringify([run().state, builders(1), builders(2), builders(3), bookNow(), refs().length, ferrets()]); if (i === 0 || i === 6 || i === 13) say('AFTER', (i + 1) * 5, 's', now); }
  await show('on the version before:');
  const back = picture();
  say('AFTER 70 s on the version before', back);
  const drop = { ...back.tables }; for (const [name, n] of Object.entries(left.tables)) if ((drop[name] ?? 0) < n) wrong.push(`${name} has fewer rows on the version before`);
  need('the file of the new loop is the same bytes', back.book === left.book);
  need('the row of the new loop is the same', back.run === left.run);
  need('its rounds and seats are the same', JSON.stringify([back.roles, back.rounds]) === JSON.stringify([left.roles, left.rounds]));
  need('its saved work is still there', back.refs.join() === left.refs.join());
  need('the version before starts nobody', back.ferrets.length === left.ferrets.length);
  need('the builder is the same process, alive', back.builderPid === left.builderPid && back.builderPid !== '');
  need('the lead hears nothing of the loop', back.heard === left.heard);
  for (const l of modelLines().filter(l => l.t > cut)) say('MODEL ASKED on the version before', l.who, l.last.slice(0, 260));
  const logs = join(home, 'logs');
  for (const f of existsSync(logs) ? readdirSync(logs) : []) for (const line of readFileSync(join(logs, f), 'utf8').split('\n').filter(l => /loops|rebuild|round/iu.test(l) && l.includes(cut.slice(0, 10))).filter(l => (/\d{4}-\d\d-\d\dT[\d:.]+Z/u.exec(l)?.[0] ?? '') > cut).slice(-15)) say('ITS JOURNAL', line.slice(0, 400));
  await daemon.halt();
  // ── there again ──
  await to(ROOT, 'THE FINAL VERSION AGAIN');
  await Bun.sleep(25_000);
  need('one builder in round 2, nobody new', builders(2).length === 1 && ferrets().length === left.ferrets.length);
  say('there again', { run: run().state, builder: (await standing(builder)).state, pid: pidOf(builder) });
  writeFileSync(finish, 'x');
  const over = await waitFor('the loop is over', 240, () => run().state !== 'active');
  await Bun.sleep(30_000);
  const end = picture();
  say('THE END', end);
  await show('at the end:');
  for (const l of heard()) say('THE LEAD HEARD', l.t.slice(11, 19), l.last.slice(0, 400));
  need('the loop goes on and passes', over && run().state === 'passed');
  need('the lead hears of the pass once', heard().filter(l => /The loop passed/u.test(l.last)).length === 1);
  need('the lead hears of round 1 once', heard().filter(l => l.last.includes('Round 1 was not finished')).length === 1);
  need('one builder in round 2, no round 3', builders(2).length === 1 && builders(3).length === 0);
  await updater('after the loop passed');
  // ── back by the whole home from the copy (the living terminals keep their sockets) ──
  await daemon.halt();
  say('THE COPY BACK', sh(join(home, '..'), 'sh', '-c', `find '${home}' -mindepth 1 -not -type s -not -type d -delete; find '${home}' -mindepth 1 -type d -empty -delete; cp -an '${copy}/.' '${home}/'; echo done`));
  await to(BEFORE, 'THE VERSION BEFORE, on the copy');
  await Bun.sleep(30_000);
  const again = await plain();
  say('AS AFTER THE COPY', again);
  say('state/loops after the copy', folder());
  need('the task and the agenda are as before the update', JSON.stringify([again.task, again.asks]) === JSON.stringify([asBefore.task, asBefore.asks]));
  need('both ferrets live', again.lead !== 'stopped' && again.lead !== undefined && again.bystander !== 'stopped' && again.bystander !== undefined && pidOf(lead) !== '' && pidOf(bystander) !== '');
  need('no file of the new loop', !folder().some(f => f.startsWith('rebuild')));
  console.log(`VERDICT ${JSON.stringify({ wordsAtStart, wordsStarted, wrong })}`);
  code = wrong.length === 0 ? 0 : 1;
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

  if (STORY === 'way-back') await wayBackStarted();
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
  // Every ferret of this home, and then its own terminal server: nothing of the rig stays on the server.
  for (const id of readdirSync(join(home, 'state/ferrets')).filter(f => f.startsWith('my'))) await daemon.call('POST', `/v1/ferrets/${id}/stop`, {}).catch(() => undefined);
  console.log('RIG its own terminals end', sh('/', 'tmux', '-S', join(home, 'state/terminals/tmux.sock'), 'kill-server') || 'yes');
  await daemon.dispose();
}
process.exit(code);
