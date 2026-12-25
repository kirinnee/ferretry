/**
 * ONE WALK through everything a ferret and the owner read about a task, on a REAL daemon with a REAL ferret start (the repository's stand-in
 * `claude`): the ferret's start text, the help, the triage and its answers, the plan and its item, the yes, built, done. It answers what was
 * read, place by place, so a test can say which words stand in it. Fake values only.
 */
import { chmod, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../../../../plugins/runtimes/tests/support/fresh-daemon.ts';

const FY = join(import.meta.dir, '../../../bin/fy.ts');

export interface Said {
  readonly place: string;
  readonly text: string;
  readonly code: number;
}

/** `said` fills as the walk goes, so a walk that stops shows where. */
export async function loopsWalk(loops: 'on' | 'off', said: Said[] = []): Promise<readonly Said[]> {
  const daemon: FreshDaemon = await startFreshDaemon({ signedInToClaude: true });
  try {
    await walk(daemon, loops, said);
    return said;
  } finally {
    await daemon.stop();
  }
}

async function walk(daemon: FreshDaemon, loops: 'on' | 'off', said: Said[]): Promise<void> {
  const credential = join(daemon.root, 'ferret-credential');
  let lead: { readonly id: string; readonly token: string } | undefined;
  const fy = async (place: string, who: 'owner' | 'lead', args: readonly string[]) => {
    const child = Bun.spawn([process.execPath, FY, ...args], {
      cwd: daemon.project,
      env: {
        HOME: daemon.userHome,
        FY_HOME: daemon.home,
        FY_URL: daemon.url,
        PATH: `${join(daemon.root, 'bin')}:/usr/bin:/bin`,
        LANG: 'C.UTF-8',
        FY_MODEL_CATALOG: 'off',
        FY_LOCAL_MODELS: 'off',
        FY_RELAY_DIRECTORY_ORIGIN: 'off',
        FY_UPDATE_CHECK: 'off',
        ...(who === 'lead' && lead !== undefined ? { FY_SESSION_ID: lead.id, FY_SESSION_TOKEN: lead.token } : {}),
      },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    said.push({ place, text: out + err, code });
    return { out, err, code };
  };
  const config = async (path: string, text: string) => {
    const put = await daemon.call('PUT', '/v1/config/file', { path, text });
    const etag = put.json?.pending?.etag ?? (put.json?.outcome === 'held' ? put.json.etag : undefined);
    if (put.status !== 200) throw new Error(`${path}: ${put.text}`);
    if (etag !== undefined) await daemon.call('POST', '/v1/config/confirm', { path, etag });
  };
  const must = <T>(value: T | undefined, what: string): T => {
    if (value === undefined) throw new Error(`${what}\n${JSON.stringify(said.at(-1))}\n${daemon.logs().slice(-1500)}`);
    return value;
  };

  await config(
    'logins/test.yaml',
    `${JSON.stringify({ store: 'environment', env: { REVIEW_FIXTURE: 'synthetic' }, harness: 'claude-code' })}\n`,
  );
  await config('profiles/plain.yaml', 'contents: []\n');
  // Two runtimes and a repository: with Loops on, a loop could run here.
  for (const name of ['build', 'check']) await config(`runtimes/${name}.yaml`, 'login: test\nprofile: plain\n');
  // Through the daemon: a file changed behind its back is held for the owner.
  await config('plugins.yaml', `work: on\nplugins:\n  loops: ${loops}\n`);
  await daemon.restart(async () => {
    // The stand-in keeps this throwaway ferret's own credential, so the walk can speak as the ferret that was really started.
    const claude = join(daemon.bin, 'claude');
    await rename(claude, join(daemon.bin, 'claude-tui'));
    await writeFile(
      claude,
      `#!/bin/sh\n[ -z "$FY_SESSION_TOKEN" ] || printf %s "$FY_SESSION_TOKEN" >"${credential}"\nexec "${daemon.bin}/claude-tui" "$@"\n`,
    );
    await chmod(claude, 0o755);
  });

  const { plugins } = (await daemon.call('GET', '/v1/plugins')).json as { plugins: { id: string; on: boolean }[] };
  const isOn = (id: string): boolean | undefined => plugins.find(each => each.id === id)?.on;
  if (isOn('board') !== true || isOn('loops') !== (loops === 'on')) throw new Error('the switches did not take');

  const started = await daemon.call('POST', '/v1/ferrets', {
    folder: daemon.project,
    runtime: 'build',
    mode: 'interactive',
  });
  const id = must(started.json?.id as string | undefined, `no start: ${started.text}`);
  for (let tries = 0; tries < 200; tries += 1) {
    if (['idle', 'stopped'].includes((await daemon.call('GET', `/v1/ferrets/${id}`)).json?.state)) break;
    await Bun.sleep(150);
  }
  said.push({
    place: 'start text',
    text: await readFile(join(daemon.home, 'state/claude-code/agent-homes', id, 'CLAUDE.md'), 'utf8'),
    code: 0,
  });
  lead = { id, token: await readFile(credential, 'utf8') };

  for (const verb of [
    '',
    'task',
    'task triage',
    'task spec',
    'task loop',
    'task stage',
    'round',
    'round start',
    'watch',
  ])
    await fy(`help: fy ${verb}`, 'lead', [...verb.split(' ').filter(Boolean), '--help']);

  const wish = async (title: string, ask: string) => {
    const made = await fy(`new: ${title}`, 'owner', [
      ...['task', 'new', title, '--kind', 'feature', '--ask', ask],
      ...['--ask-source', 'https://example.test/chat/1', '--assignee', id, '--json'],
    ]);
    const taskId = must((JSON.parse(made.out || '{}') as { task?: { id: string } }).task?.id, 'no task');
    said.pop();
    return taskId;
  };
  /** The task as the page reads it, and every item on its topic. */
  const items = async (about: string, task: string) => {
    const shown = await daemon.call('GET', `/v1/board/tasks/${task}`);
    said.push({ place: `${about}the task page`, text: shown.text, code: shown.status === 200 ? 0 : shown.status });
    const state = await daemon.call('GET', `/v1/board/tasks/${task}/spec`);
    said.push({
      place: `${about}where the yes stands`,
      text: state.text,
      code: state.status === 200 ? 0 : state.status,
    });
    const topic = (shown.json?.task?.work?.topic?.id ?? shown.json?.card?.work?.topic?.id) as string | undefined;
    const list = topic === undefined ? undefined : await daemon.call('GET', `/v1/agendas?topic=${topic}`);
    for (const row of (list?.json?.agendas ?? []) as { id: string; title: string }[])
      said.push({
        place: `${about}item: ${row.title}`,
        text: (await daemon.call('GET', `/v1/agendas/${row.id}`)).text,
        code: 0,
      });
  };
  const triage = (task: string, size: string) => [
    ...['task', 'triage', task, '--kind', 'make', '--size', size, '--risk', 'low'],
  ];
  const answer = (value: string) => ['--loop', value, '--loop-why', 'easy to miss'];
  const onlyOn = loops === 'on' ? answer('no') : [];

  const small = await wish('Badge colour', 'Make the badge green.');
  await fy('a helper on an untriaged wish', 'lead', ['new', '--task', small, '--runtime', 'build', 'Make it green']);
  await fy('triage without an answer', 'lead', triage(small, 'small'));
  await fy('triage, small', 'lead', [...triage(small, 'small'), ...onlyOn]);
  await fy('triage again with --loop yes', 'lead', [...triage(small, 'small'), ...answer('yes')]);
  await fy('stage to spec', 'lead', ['task', 'stage', small, 'spec', '--reason', 'triaged']);
  const template = await fy('spec template', 'lead', ['task', 'spec', '--template', 'make']);
  await fy('spec template, tiny', 'lead', ['task', 'spec', '--template', 'tiny']);
  const file = join(daemon.root, 'plan.md');
  const formed: Readonly<Record<string, string>> = {
    '## Done when': '- G1: the badge is green',
    '## Built check': '- run: bun test (proves G1)',
    '## Fits with the open work': 'nothing fits: a badge of its own',
  };
  await writeFile(
    file,
    template.out
      .split('\n')
      .flatMap(line => (line.startsWith('## ') ? [line, formed[line] ?? 'said', ''] : [line]))
      .join('\n'),
  );
  await fy('the plan is sent', 'lead', ['task', 'spec', small, '--file', file]);
  await items('', small);
  await fy('the yes', 'owner', ['task', 'approve', small]);
  await fy('built', 'lead', ['task', 'stage', small, 'built', '--reason', 'checked']);

  // One of the four that always get a plan (docs/board.md "Never tiny").
  const paid = await wish('Small plan price', 'Raise the price of the small plan from 5 to 6 dollars.');
  await fy('money, called tiny', 'lead', [...triage(paid, 'tiny'), ...onlyOn]);
  await fy('money, triaged', 'lead', [
    ...['task', 'triage', paid, '--kind', 'make', '--size', 'small', '--risk', 'medium'],
    ...(loops === 'on' ? answer('yes') : []),
  ]);
  await fy('money, to its plan', 'lead', ['task', 'stage', paid, 'spec', '--reason', 'triaged']);
  await fy('money, the plan is sent', 'lead', ['task', 'spec', paid, '--file', file]);
  await items('money: ', paid);

  const tiny = await wish('Badge corner', 'Round the corner of the badge.');
  await fy('triage, tiny', 'lead', [...triage(tiny, 'tiny'), ...onlyOn]);
  await fy('built, tiny', 'lead', ['task', 'stage', tiny, 'built', '--reason', 'checked']);
  await fy('fy task loop', 'lead', ['task', 'loop', tiny, 'yes', '--why', 'easy to miss']);
  await fy('fy round start', 'lead', [
    ...['round', 'start', small, '--folder', daemon.project, '--builder', 'build', '--reviewer', 'check'],
  ]);
  await fy('fy round show', 'lead', ['round', 'show', small]);
  await fy('task show', 'lead', ['task', 'show', small]);
  await fy('board', 'lead', ['board']);
  await fy('signal done', 'lead', ['signal', 'done', 'the badge is green']);
  await Bun.sleep(1500);
  // Every line the Board sent the ferret stands in its queue.
  await fy('what was sent to the ferret', 'owner', ['queue', id]);
  for (const name of await readdir(join(daemon.home, 'state'), { recursive: true }))
    if (/(queue|outbox|conversation).*\.(jsonl?|txt)$/u.test(name) && name.includes(id))
      said.push({ place: `sent: ${name}`, text: await readFile(join(daemon.home, 'state', name), 'utf8'), code: 0 });
}

/** The words that say a loop, a round or a second look. */
export const LOOP_WORDS =
  /\b(?:loops?|rounds?|review(?:s|ed|er|ers)?|fy watch)\b|nobody else|another ferret|somebody else/iu;
