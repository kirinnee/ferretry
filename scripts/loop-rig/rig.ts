/** A real daemon from this checkout, real Claude Code, a made-up model: one task on the rebuild loop from its start to its pass. */
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { bootRealDaemon } from '../../packages/cli/tests/integration/support/real-daemon.ts';

const [wrapper, out] = process.argv.slice(2) as [string, string];
const ROOT = process.cwd();
const T0 = Date.now();
const log = (...words: unknown[]): void => {
  const line = `[${((Date.now() - T0) / 1000).toFixed(0).padStart(4)}s] ${words.map(w => (typeof w === 'string' ? w : JSON.stringify(w))).join(' ')}`;
  console.log(line);
};
const sh = (cwd: string, ...cmd: string[]): string => {
  const done = Bun.spawnSync(cmd, { cwd, env: { ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.invalid', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.invalid' } });
  return `${done.stdout.toString()}${done.stderr.toString()}`.trim();
};
const bin = join(out, 'bin');
mkdirSync(bin, { recursive: true });
writeFileSync(join(bin, 'fy'), `#!/bin/sh\nexec '${process.execPath}' '${ROOT}/packages/cli/bin/fy.ts' "$@"\n`, { mode: 0o755 });
writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec '${wrapper}' "$@"\n`, { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;

const daemon = await bootRealDaemon([{ id: 'fx-lead', mode: 'interactive' }], {
  'config/harness-claude-code.yaml': `binary: ${join(bin, 'claude')}\npermissionMode: auto\nchannels: false\n`,
  'config/logins/rig.yaml': 'harness: claude-code\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: ${secret:RIG_TOKEN}\n',
  'config/runtimes.yaml': 'defaultRuntime: rig\nautoResume: false\n',
  'config/connections.yaml': 'relay:\n  - source: discovery\n    enabled: false\n',
  'config/loops.yaml': `build:\n  engine: rebuild\n  rounds: 4\n  makers: 1\n`,
}, { workOn: true });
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
let code = 1;
try {
  await api('POST', '/v1/secrets', { name: 'RIG_TOKEN', value: 'made-up-value-for-a-rig' });
  await confirm();
  await api('PUT', '/v1/config/file', { path: 'instructions/rig.yaml', text: 'text: |\n  Be brief.\n', etag: '' });
  await fy('owner', 'profile', 'build', 'rig', '--layer', 'instructions/rig', '--yes');
  await fy('owner', 'runtime', 'add', 'rig', '--login', 'rig', '--profile', 'rig', '--yes');
  await confirm();
  for (let i = 0; i < 40 && !(await daemon.fy('owner', ['runtimes'])).out.includes('rig'); i += 1) await Bun.sleep(1000);
  await fy('owner', 'runtimes');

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
  await fy('owner', 'task', 'triage', id, '--kind', 'make', '--size', 'small', '--risk', 'low');
  await fy('owner', 'task', 'stage', id, 'spec', '--reason', 'triaged');
  const plan = join(out, 'plan.md');
  const template = (await daemon.fy('owner', ['task', 'spec', '--template', 'make'])).out;
  log('template', template);
  writeFileSync(plan, readFileSync(join(import.meta.dir, 'plan.md'), 'utf8'));
  await fy('owner', 'task', 'spec', id, '--file', plan);
  await fy('owner', 'task', 'approve', id);
  await fy('owner', 'task', 'show', id);
  const started = await fy('fx-lead', 'round', 'start', id, '--folder', repo, '--builder', 'rig', '--reviewer', 'rig');
  if (started.code !== 0) throw new Error('the loop did not start');
  let last = '';
  for (let i = 0; i < 300; i += 1) {
    await Bun.sleep(2000);
    const run = JSON.parse((await daemon.call('GET', `/v1/rounds/${id}/run`)).text) as { state?: string; reason?: string };
    const show = (await daemon.call('GET', `/v1/rounds/${id}/loop`)).text;
    const status = (await daemon.fy('owner', ['status'])).out.replace(/\s+/gu, ' ').slice(0, 500);
    const now = `${JSON.stringify(run).slice(0, 300)} ${show.slice(0, 1200)}`;
    if (now !== last) log('NOW', now, '| status', status);
    last = now;
    if (picture() !== before) throw new Error(`the lead's folder changed: ${picture()}`);
    if (run.state !== undefined && run.state !== 'active') break;
  }
  await fy('owner', 'round', 'status', id);
  await fy('owner', 'task', 'show', id);
  log('branches', sh(repo, 'git', 'log', '--oneline', '--all', '--decorate'));
  log('greeting', sh(repo, 'git', 'show', `loop/${id}:greeting.txt`));
  await Bun.sleep(3000);
  log('worktrees', sh(repo, 'git', 'worktree', 'list'));
  code = sh(repo, 'git', 'show', `loop/${id}:greeting.txt`) === 'hello reader' ? 0 : 1;
} catch (error) {
  log('FAILED', String(error));
} finally {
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
