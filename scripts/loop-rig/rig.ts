/** TODAY'S loop on a real daemon with the real Claude Code and a made-up model: only Ferretry restarts under a working builder, then the computer. */
import { mkdirSync, rmSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { bootRealDaemon } from '../../packages/cli/tests/integration/support/real-daemon.ts';

const [wrapper, out] = process.argv.slice(2) as [string, string];
const log = (...words: unknown[]): void =>
  console.log(new Date().toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles' }), 'Pacific', ...words.map(w => (typeof w === 'string' ? w : JSON.stringify(w))));
const sh = (cwd: string, ...cmd: string[]): string => {
  const done = Bun.spawnSync(cmd, { cwd, env: { ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.invalid', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.invalid' } });
  return `${done.stdout.toString()}${done.stderr.toString()}`.trim();
};
const bin = join(out, 'bin');
mkdirSync(bin, { recursive: true });
writeFileSync(join(bin, 'fy'), `#!/bin/sh\nexec '${process.execPath}' '${process.cwd()}/packages/cli/bin/fy.ts' "$@"\n`, { mode: 0o755 });
writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec '${wrapper}' "$@"\n`, { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;
const daemon = await bootRealDaemon([{ id: 'fx-lead', mode: 'interactive' }], {
  'config/harness-claude-code.yaml': `binary: ${join(bin, 'claude')}\npermissionMode: auto\nchannels: false\n`,
  'config/logins/rig.yaml': 'harness: claude-code\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: ${secret:RIG_TOKEN}\n',
  'config/instructions/rig.yaml': 'text: |\n  Be brief.\n',
  // Neither auto-resume nor the Warden is set: both stand as a new machine has them.
  'config/runtimes.yaml': 'defaultRuntime: rig\n',
  'config/connections.yaml': 'relay:\n  - source: discovery\n    enabled: false\n',
}, { workOn: true, restartable: true, preload: join(import.meta.dir, 'calm.ts') });
const home = daemon.home;
const fy = async (who: string, ...args: string[]) => {
  const ran = await daemon.fy(who, args);
  log(`$ fy ${args.join(' ').slice(0, 200)} -> ${ran.code} ${(ran.out + ran.err).trim().slice(0, 500)}`);
  return ran;
};
const api = async (method: string, path: string, body?: unknown) => {
  const done = await daemon.call(method, path, body);
  log(`${method} ${path} -> ${done.status} ${done.text.slice(0, 120)}`);
};
const confirm = async (): Promise<void> => {
  const { pending = [] } = JSON.parse((await daemon.call('GET', '/v1/config/status')).text) as { pending?: { path: string; etag: string }[] };
  for (const held of pending) await api('POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
};
const told = (path: string): string => { try { return readFileSync(path, 'utf8').trim(); } catch { return 'none'; } };
type Ferret = { id: string; state: string; stateAt: string; cause?: { kind: string }; harnessConversation?: string; launchCount?: number };
const helpers = (): Ferret[] =>
  readdirSync(join(home, 'state/ferrets'))
    .filter(id => id !== 'fx-lead' && existsSync(join(home, 'state/ferrets', id, 'ferret.json')))
    .flatMap(id => { try { return [JSON.parse(readFileSync(join(home, 'state/ferrets', id, 'ferret.json'), 'utf8')) as Ferret]; } catch { return []; } })
    .sort((a, b) => a.id.localeCompare(b.id));
const said = new Map<string, string>();
let end: Record<string, string[]> = {};
const watch = async (seconds: number, until: () => boolean = () => false): Promise<void> => {
  for (let n = 0; n < seconds && !until(); n += 1) {
    for (const f of helpers()) {
      const now = `${f.state}${f.cause === undefined ? '' : ` (${f.cause.kind})`}, conversation ${f.harnessConversation?.slice(0, 8) ?? 'none yet'}, launches ${f.launchCount ?? 0}`;
      if (said.get(f.id) !== now) { log('  BUILDER', f.id, now); (end[f.id] ??= []).push(f.cause?.kind ?? f.state); }
      said.set(f.id, now);
    }
    await Bun.sleep(1000);
  }
};
const work = (): { who: string; note: string; t: string }[] => told(process.env.RIG_LOG as string).split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l));
let code = 1;
try {
  const etag = (JSON.parse((await daemon.call('GET', '/v1/config/file?path=connections.yaml')).text) as { etag?: string }).etag;
  await api('PUT', '/v1/config/file', { path: 'connections.yaml', text: 'direct:\n  host: 127.0.0.1\n  port: 0\nrelay:\n  - source: discovery\n    enabled: false\n', etag });
  await api('POST', '/v1/secrets', { name: 'RIG_TOKEN', value: 'made-up-value-for-a-rig' });
  await confirm();
  await fy('owner', 'profile', 'build', 'rig', '--layer', 'instructions/rig', '--yes');
  await fy('owner', 'runtime', 'add', 'rig-review', '--login', 'rig', '--profile', 'rig', '--yes');
  await confirm();
  for (let i = 0; i < 40 && !(await daemon.fy('owner', ['runtimes'])).out.includes('rig-review'); i += 1) await Bun.sleep(1000);
  await fy('owner', 'runtimes');
  const lead = JSON.parse(told(join(home, 'state/ferrets/fx-lead/ferret.json'))) as { folder: string };
  const repo = join(lead.folder, 'project');
  mkdirSync(repo);
  sh(repo, 'git', 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'read.me'), 'a project\n');
  sh(repo, 'git', 'add', '.');
  sh(repo, 'git', 'commit', '-q', '-m', 'base');
  const made = await fy('owner', 'task', 'new', 'Say hello', '--kind', 'feature', '--ask', 'Greet the reader.', '--ask-source', 'https://example.test/1', '--assignee', 'fx-lead', '--json');
  const id = (made.json as { task: { id: string } }).task.id;
  await fy('owner', 'task', 'triage', id, '--kind', 'make', '--size', 'small', '--risk', 'low', '--loop', 'yes', '--loop-why', 'a wrong greeting hurts');
  await fy('owner', 'task', 'stage', id, 'spec', '--reason', 'triaged');
  writeFileSync(join(out, 'plan.md'), readFileSync(join(import.meta.dir, 'plan.md'), 'utf8'));
  await fy('owner', 'task', 'spec', id, '--file', join(out, 'plan.md'));
  await fy('owner', 'task', 'approve', id);
  const started = await fy('fx-lead', 'round', 'start', id, '--folder', repo, '--builder', 'rig', '--reviewer', 'rig-review');
  if (started.code !== 0) throw new Error('the loop did not start');
  await watch(150, () => work().some(l => l.note.includes('FIRST WORK')));
  if (!work().some(l => l.note.includes('FIRST WORK'))) throw new Error('no builder came to work');
  await watch(5);
  const first = helpers()[0] as Ferret;
  log('AT WORK', first.id, 'conversation', first.harnessConversation, 'and nobody else:', helpers().length === 1);
  const restart = async (computer: boolean): Promise<void> => {
    await fy('owner', 'daemon', 'stop');
    if (computer) for (const socket of sh(home, 'find', home, '-name', 'tmux.sock').split('\n').filter(Boolean)) log('the terminals end', sh(home, 'tmux', '-S', socket, 'kill-server'));
    await fy('owner', 'daemon', 'start');
    log(computer ? 'THE COMPUTER RESTARTED' : 'ONLY FERRETRY RESTARTED');
  };
  const picture = (): object => ({
    builders: helpers().map(f => ({ id: f.id, state: f.state, cause: f.cause?.kind, launches: f.launchCount, conversation: f.harnessConversation })),
    asked: work().filter(l => l.note.includes('sleep 500')).map(l => `${l.who}: ${l.note.slice(6, 40)}`),
  });
  await restart(false);
  await watch(75);
  const kept = helpers();
  log('AFTER THE RESTART OF ONLY FERRETRY', picture());
  const ferretryOk = kept.length === 1 && kept[0]?.id === first.id && kept[0].state !== 'stopped' && kept[0].harnessConversation === first.harnessConversation && kept[0].launchCount === first.launchCount;
  end = {};
  // RIG_LATE: the computer is up before its internet line is, for so many seconds.
  const late = Number(process.env.RIG_LATE ?? 0);
  const OFFLINE = join(import.meta.dir, 'OFFLINE');
  if (late > 0) { writeFileSync(OFFLINE, 'x'); await Bun.sleep(1000); log('the internet is down'); }
  await restart(true);
  if (late > 0) { await watch(late); rmSync(OFFLINE); log('the internet is back'); }
  await watch(Number(process.env.RIG_AFTER ?? (late > 0 ? 240 : 150)));
  log('RESUME REPORT', told(join(home, 'state/ferrets/auto-resume-summary.json')).replace(/\s+/gu, ' '));
  log('AFTER THE RESTART OF THE COMPUTER', picture());
  log('WHAT THE WARDEN OWES', told(join(home, 'state/warden/boot-recovery.json')).replace(/\s+/gu, ' '));
  const warden = JSON.parse(told(join(home, 'state/warden/state.json')).replace(/^none$/u, '{}')) as { actions?: unknown[]; revive?: unknown };
  log('WHAT THE WARDEN DID', JSON.stringify(warden.actions ?? []).slice(-1500), 'revive memory', JSON.stringify(warden.revive ?? null).slice(0, 900));
  await fy('owner', 'round', 'status', id);
  const back = helpers();
  const verdict = {
    onlyFerretry: ferretryOk,
    buildersAfterTheComputer: back.length,
    theFirstWasStoppedByUs: (end[first.id] ?? []).includes('stopped'),
    theFirstIsUp: back.find(f => f.id === first.id)?.state !== 'stopped',
    sameConversation: back.find(f => f.id === first.id)?.harnessConversation === first.harnessConversation,
    itWentOn: work().some(l => l.who === first.id && l.note.includes('GOES ON')),
    ferretsWithABill: [...new Set(work().map(l => l.who))].filter(Boolean).length,
  };
  log('VERDICT', verdict);
  code = verdict.onlyFerretry && verdict.buildersAfterTheComputer === 1 && !verdict.theFirstWasStoppedByUs && verdict.theFirstIsUp && verdict.sameConversation && verdict.itWentOn && verdict.ferretsWithABill === 1 ? 0 : 1;
} catch (error) {
  log('FAILED', String(error));
} finally {
  for (const f of helpers()) log('journal', f.id, `\n${told(join(home, 'state/ferrets', f.id, 'history.jsonl')).split('\n').slice(-14).map(l => l.slice(0, 260)).join('\n')}`);
  const logs = join(home, 'logs');
  if (existsSync(logs)) for (const f of readdirSync(logs)) log('log', f, readFileSync(join(logs, f), 'utf8').split('\n').filter(l => /loops|warden|error/iu.test(l)).slice(-15).map(l => l.slice(0, 300)).join('\n'));
  await daemon.fy('owner', ['stop', 'children', 'fx-lead', '--yes']);
  await daemon.dispose();
}
process.exit(code);
