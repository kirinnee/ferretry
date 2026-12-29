/**
 * GOING BACK (plan number 4, the proof that must hold): one FY_HOME, two real daemons one after the other.
 *
 *   NEW build writes items (one of each type, parts left out, ticks)  ->  stop
 *   OLD build opens the SAME home: list, read, `show --yaml`, answer one, rewrite two as its own file (show, change, put), `--changes`  ->  stop
 *   NEW build again: everything readable; a rewritten one holds the old build's words, every word of before and its ticks.
 *
 * Usage (from the NEW tree, devshell entered, both trees installed):  bun scripts/test/going-back/going-back.ts <old-root> [--one]
 * `--one` writes only the todo item. Fake values only; loopback only; the home is a temp folder and is removed at the end.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { itemFile } from '../../../packages/core/asks/contract/testing/item-file.ts';

const NEW = resolve(import.meta.dir, '../../..');
const OLD = resolve(process.argv[2] ?? '');
const ONE = process.argv.includes('--one');
if (process.argv[2] === undefined) throw new Error('usage: going-back.ts <old-root> [--one]');

const STAMP = '2026-11-13T00:00:00.000Z';
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = ''): void => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${detail}`}`);
};

interface Running {
  readonly root: string;
  readonly url: string;
  readonly admin: string;
  stop(): Promise<void>;
}

const root = await mkdtemp(join(tmpdir(), 'fy-going-back-'));
const home = join(root, 'fy-home');
const userHome = join(root, 'user-home');
await mkdir(userHome, { recursive: true });
for (const path of ['config', 'state/ferrets/lead1']) await mkdir(join(home, path), { recursive: true });
await writeFile(join(home, 'home.json'), JSON.stringify({ format: 1, createdBy: 'going-back', createdAt: STAMP }));
const token = `fys_${randomBytes(32).toString('base64url')}`;

const base = {
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: userHome,
  TMPDIR: process.env.TMPDIR ?? '/tmp',
  LANG: 'C.UTF-8',
  FY_HOME: home,
  FY_MODEL_CATALOG: 'off',
  FY_LOCAL_MODELS: 'off',
  FY_RELAY_DIRECTORY_ORIGIN: 'off',
  FY_UPDATE_CHECK: 'off',
  FYD_BACKGROUND_DELAY_SECONDS: '3600',
};

/** The ferret records of the build that boots first are schema-checked by THAT build: each build is handed the same files, written by the new one. */
async function seedFerret(): Promise<void> {
  const { FerretRecordSchema } = await import(join(NEW, 'packages/core/ferrets/contract/ids.ts'));
  const { FerretTokensSchema } = await import(join(NEW, 'packages/core/ferrets/contract/state.ts'));
  await writeFile(
    join(home, 'state/ferrets/lead1/ferret.json'),
    JSON.stringify(
      FerretRecordSchema.parse({
        format: 1,
        id: 'lead1',
        name: 'lead1',
        role: 'lead',
        mode: 'interactive',
        harness: 'codex',
        runner: 'tmux',
        folder: root,
        state: 'starting',
        birth: 'person',
        createdAt: STAMP,
        stateAt: STAMP,
      }),
    ),
  );
  await writeFile(
    join(home, 'state/ferrets/tokens.json'),
    JSON.stringify(
      FerretTokensSchema.parse({
        format: 1,
        tokens: [{ ferret: 'lead1', digest: createHash('sha256').update(token).digest('hex'), issuedAt: STAMP }],
      }),
    ),
    { mode: 0o600 },
  );
}

async function boot(tree: string): Promise<Running> {
  const { testDaemon } = await import(join(tree, 'packages/core/kernel/testing/test-daemon.ts'));
  const launch = testDaemon(join(tree, 'packages/core/kernel/host/fyd.ts'));
  const child = Bun.spawn({
    cmd: [...launch.cmd],
    cwd: tree,
    env: { ...base, ...launch.env, FY_PORT: '0' },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const log: string[] = [];
  let ready = false;
  const pump = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true });
      log.push(text);
      if (/\bfyd \S+ ready \(/u.test(text)) ready = true;
    }
  };
  void pump(child.stderr as ReadableStream<Uint8Array>);
  void pump(child.stdout as ReadableStream<Uint8Array>);
  const until = Date.now() + 120_000;
  while (!ready && Date.now() < until) {
    if (child.exitCode !== null)
      throw new Error(`fyd (${tree}) exited ${String(child.exitCode)}: ${log.join('').slice(-2000)}`);
    await Bun.sleep(50);
  }
  if (!ready) throw new Error(`fyd (${tree}) was not ready: ${log.join('').slice(-2000)}`);
  const run = JSON.parse(await readFile(join(home, 'run/daemon.json'), 'utf8')) as { port: number };
  const admin = (await readFile(join(home, 'state/gate/admin-token'), 'utf8')).trim();
  return {
    root: tree,
    url: `http://127.0.0.1:${String(run.port)}`,
    admin,
    async stop() {
      child.kill('SIGTERM');
      await Promise.race([child.exited, Bun.sleep(15_000)]);
      child.kill('SIGKILL');
      await Bun.sleep(300);
    },
  };
}

const call = async (
  d: Running,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; text: string; json: any }> => {
  const response = await fetch(`${d.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${d.admin}`,
      'x-ferretry-client': 'cli',
      accept: 'application/json',
      'x-fy-request-id': crypto.randomUUID(),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, text, json };
};

/** `fy …` of a given tree, as the owner. */
async function fy(d: Running, args: readonly string[]): Promise<{ code: number; out: string; err: string }> {
  const proc = Bun.spawn({
    cmd: [process.execPath, join(d.root, 'packages/cli/bin/fy.ts'), ...args],
    cwd: d.root,
    env: { ...base, FY_URL: d.url },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, out, err };
}

// ─── the items (made-up words) ────────────────────────────────────────────────────────────────────────────────

const TOPIC_BODY = {
  topic: {
    title: 'Garden shed rebuild',
    premise: 'A fake topic for the going-back proof.',
    context: '',
    tabs: [{ id: 'plan', title: 'Plan', type: 'status', body: 'Frame first, roof second.' }],
  },
};

const common = itemFile({
  topic: 'A1',
  about: 'The shed frame needs three small jobs before the roof goes on.',
  where: 'The base is level and the frame boards are cut.',
  need: 'Tick the jobs as you finish them.',
  tabs: [
    { id: 'notes', title: 'Notes', body: 'The saw is in the blue box.' },
    { id: 'plan-ref', 'from-topic': 'plan' },
  ],
  after: 'Then the roof boards are ordered.',
});

const ITEMS: Record<string, Record<string, unknown>> = {
  todo: {
    ...common,
    title: 'Three jobs on the shed frame',
    type: 'todo',
    steps: [
      { id: 'level', text: 'Check the base is level', detail: 'Use the long spirit level.' },
      { id: 'brace', text: 'Fit the corner braces' },
      { id: 'paint', text: 'Paint the lower boards', detail: 'One coat is enough for now.' },
    ],
  },
  choice: {
    ...common,
    title: 'Roof colour',
    type: 'choice',
    options: [{ label: 'Green', detail: 'Matches the fence.' }, { label: 'Grey' }, { label: 'Red' }],
    recommended: 'Green',
    why: 'It hides the moss best.',
  },
  form: {
    ...common,
    title: 'Window sizes',
    type: 'form',
    fields: [
      { id: 'width', type: 'text', label: 'How wide, in centimetres?' },
      { id: 'style', type: 'one', label: 'Which style?', options: [{ label: 'Round' }, { label: 'Square' }] },
    ],
  },
  'long-form': {
    ...common,
    title: 'Shed rules',
    type: 'long-form',
    sections: [
      {
        id: 'tools',
        title: 'Tools',
        body: 'Where the tools live.',
        field: { type: 'text', label: 'Which tools stay?' },
      },
      { id: 'locks', title: 'Locks', body: 'Padlock or latch.', field: { type: 'yesno', label: 'Fit a padlock?' } },
    ],
  },
  'got-it': { ...common, title: 'Delivery on Friday', type: 'got-it' },
  // nothing said but what to do
  'todo-left-out': itemFile({
    topic: 'A1',
    title: 'One job, nothing else said',
    type: 'todo',
    about: 'The laptop waits for its update.',
    where: 'The update is loaded.',
    need: 'Restart the laptop.',
    tabs: 'not-needed',
    steps: [{ id: 'restart', text: 'Restart the laptop' }],
    after: 'Then the update is finished.',
  }),
};

/** What the old build writes into an item, before the words that stand there. */
const REWROTE = 'The old build wrote this line.';

const names = ONE ? ['todo'] : Object.keys(ITEMS);
const made = new Map<string, string>();

// ─── 1. the NEW build writes ──────────────────────────────────────────────────────────────────────────────────

try {
  await seedFerret();
  let d = await boot(NEW);
  console.log(`# new build ${NEW} on ${home}`);
  // Work is off until somebody turns it on: here the owner does, at the machine.
  const work = await call(d, 'PUT', '/v1/config/file', { path: 'plugins.yaml', text: 'work: on\n' });
  check('new: Work is turned on', work.status === 200, work.text);
  // The doors of Topics open at the next start.
  await d.stop();
  d = await boot(NEW);
  const topic = await call(d, 'POST', '/v1/topics', TOPIC_BODY);
  const topicId = String(topic.json?.id);
  check('new: the topic is made', topic.status === 200 && typeof topic.json?.id === 'string', topic.text);
  for (const name of names) {
    const created = await call(d, 'POST', '/v1/agendas', { item: { ...ITEMS[name], topic: topicId } });
    check(`new: item ${name} is made`, created.status === 200 && typeof created.json?.id === 'string', created.text);
    if (typeof created.json?.id === 'string') made.set(name, created.json.id as string);
  }
  const todoId = made.get('todo') as string;
  const wordsOf = async (id: string, step: string): Promise<string> =>
    ((await call(d, 'GET', `/v1/agendas/${id}`)).json?.page?.steps ?? []).find(
      (each: { id: string }) => each.id === step,
    )?.text ?? '';
  const tick = await call(d, 'PUT', `/v1/agendas/${todoId}/ticks`, {
    round: 1,
    step: 'level',
    text: await wordsOf(todoId, 'level'),
    done: true,
  });
  check('new: a tick is taken', tick.status === 200 && tick.json?.changed === true, tick.text);
  const tick2 = await call(d, 'PUT', `/v1/agendas/${todoId}/ticks`, {
    round: 1,
    step: 'paint',
    text: await wordsOf(todoId, 'paint'),
    done: true,
  });
  check('new: a second tick is taken', tick2.status === 200 && tick2.json?.changed === true, tick2.text);
  const before = await call(d, 'GET', `/v1/agendas/${todoId}`);
  const newRead = before.json;
  check(
    'new: the read carries its page with both ticks',
    Object.keys(newRead?.page?.ticks?.done ?? {}).length === 2,
    before.text.slice(0, 300),
  );
  check('new: the version did not move on a tick', newRead?.etag === `${todoId}.v1`, String(newRead?.etag));

  if (made.has('todo-left-out')) {
    const leftOut = made.get('todo-left-out') as string;
    const t3 = await call(d, 'PUT', `/v1/agendas/${leftOut}/ticks`, {
      round: 1,
      step: 'restart',
      text: await wordsOf(leftOut, 'restart'),
      done: true,
    });
    check('new: the left-out todo is ticked', t3.status === 200, t3.text);
    const stale = await call(d, 'PUT', `/v1/agendas/${leftOut}/ticks`, {
      round: 1,
      step: 'restart',
      text: 'Other words',
      done: false,
    });
    check('new: a tap on words the step no longer has is refused 409', stale.status === 409, stale.text);
  }
  await d.stop();
  // ─── 2. the OLD build opens the same home ──────────────────────────────────────────────────────────────────

  d = await boot(OLD);
  console.log(`# old build ${OLD} on the same home`);
  const listed = await call(d, 'GET', `/v1/agendas?topic=${topicId}`);
  check(
    'old: lists the agendas',
    listed.status === 200 && (listed.json?.agendas?.length ?? 0) === names.length,
    listed.text.slice(0, 300),
  );
  for (const name of names) {
    const id = made.get(name) as string;
    const read = await call(d, 'GET', `/v1/agendas/${id}`);
    check(
      `old: reads ${name}`,
      read.status === 200 && typeof read.json?.agenda?.premise === 'string' && read.json.agenda.premise !== '',
      read.text.slice(0, 300),
    );
    const plainWords = JSON.stringify(read.json?.agenda ?? {});
    const wantWords =
      name === 'todo'
        ? [
            'Check the base is level',
            'Fit the corner braces',
            'Use the long spirit level.',
            'Tick the jobs as you finish them.',
            'The saw is in the blue box.',
          ]
        : [];
    for (const word of wantWords)
      check(`old: ${name} still says "${word}"`, plainWords.includes(word), plainWords.slice(0, 200));
    const shown = await fy(d, ['topic', 'agenda', 'show', id, '--yaml']);
    check(
      `old: show --yaml of ${name}`,
      shown.code === 0 && shown.out.includes('rounds'),
      shown.err + shown.out.slice(0, 200),
    );
  }
  for (const name of names) {
    const id = made.get(name) as string;
    const yaml = await fy(d, ['topic', 'agenda', 'show', id, '--yaml']);
    const file = join(root, `${name}-as-old-wrote-it.yaml`);
    await writeFile(file, yaml.out);
    const same = await fy(d, ['topic', 'agenda', 'put', id, '--file', file]);
    check(
      `old: its own unchanged file of ${name} is accepted as no change`,
      same.code === 0 && /no change/iu.test(same.out + same.err),
      same.err + same.out,
    );
  }
  const changes0 = await fy(d, ['topic', 'agenda', 'show', todoId, '--changes']);
  check('old: --changes answers (no earlier version yet)', changes0.code === 0, changes0.err + changes0.out);
  // answer one (the choice, or the todo when only one item)
  const answerTarget = made.get('choice') ?? todoId;
  const answerRead = await call(d, 'GET', `/v1/agendas/${answerTarget}`);
  const answer = ONE
    ? await call(d, 'POST', `/v1/agendas/${answerTarget}/answer`, {
        etag: answerRead.json.etag,
        reply: { type: 'form', values: { steps: ['Check the base is level'] } },
      })
    : await call(d, 'POST', `/v1/agendas/${answerTarget}/answer`, {
        etag: answerRead.json.etag,
        reply: { type: 'choice', choice: 'green' },
      });
  check('old: answers one item', answer.status === 200, answer.text);
  // the old build answers a long form too (a form reply: its text answers only)
  if (made.has('long-form')) {
    const lf = made.get('long-form') as string;
    const lfRead = await call(d, 'GET', `/v1/agendas/${lf}`);
    const lfAnswer = await call(d, 'POST', `/v1/agendas/${lf}/answer`, {
      etag: lfRead.json.etag,
      reply: { type: 'form', values: { tools: 'A spade' } },
    });
    check('old: answers a long form', lfAnswer.status === 200, lfAnswer.text);
  }
  /** The way the old build rewrites an item with a page: its own file, one line more, put. */
  const rewriteAsOld = async (id: string): Promise<{ readonly ok: boolean; readonly said: string }> => {
    const shown = await fy(d, ['agenda', 'show', id, '--yaml']);
    if (shown.code !== 0) return { ok: false, said: shown.err + shown.out };
    const doc = Bun.YAML.parse(shown.out) as Record<string, unknown>;
    const file = join(root, `${id}-rewritten-by-old.yaml`);
    await writeFile(file, JSON.stringify({ ...doc, where: `${REWROTE} ${String(doc.where)}` }));
    const etagOf = async () => (await call(d, 'GET', `/v1/agendas/${id}`)).json?.etag as unknown;
    const before = await etagOf();
    const put = await fy(d, ['agenda', 'put', id, '--file', file]);
    return { ok: put.code === 0 && (await etagOf()) !== before, said: put.err + put.out };
  };
  // A TICKED todo too: its steps are the same, so its tick stays.
  if (made.has('todo-left-out')) {
    const rewritten = await rewriteAsOld(made.get('todo-left-out') as string);
    check('old: rewrites a ticked item', rewritten.ok, rewritten.said);
  }
  const rewriteTarget = made.get('form') ?? made.get('got-it') ?? todoId;
  const rewriteTargetName = [...made.entries()].find(([, id]) => id === rewriteTarget)?.[0] ?? 'todo';
  if (rewriteTarget === answerTarget) {
    check('old: rewrite skipped (only one item and it was answered)', true);
  } else {
    const rewritten = await rewriteAsOld(rewriteTarget);
    check(`old: rewrites ${rewriteTargetName}`, rewritten.ok, rewritten.said);
    const changes1 = await fy(d, ['topic', 'agenda', 'show', rewriteTarget, '--changes']);
    check(
      'old: --changes of the rewritten one',
      changes1.code === 0 && changes1.out.length > 0,
      changes1.err + changes1.out,
    );
  }
  await d.stop();

  // ─── 3. the NEW build again ────────────────────────────────────────────────────────────────────────────────

  d = await boot(NEW);
  console.log('# new build again on the same home');
  // The old build's file holds the parts it knows. What it wrote is an item as it wrote them: every word stands, and so do the ticks.
  const touched = new Set([rewriteTarget === answerTarget ? undefined : rewriteTarget, made.get('todo-left-out')]);
  for (const name of names) {
    const id = made.get(name) as string;
    const read = await call(d, 'GET', `/v1/agendas/${id}`);
    check(`new again: reads ${name}`, read.status === 200, read.text.slice(0, 300));
    if (touched.has(id)) {
      const words = JSON.stringify(read.json?.agenda ?? {});
      const wrote = ITEMS[name] as { readonly now: string; readonly overview: readonly { readonly text: string }[] };
      check(`new again: ${name} holds the line the old build wrote`, words.includes(REWROTE), read.text.slice(0, 300));
      for (const part of [...wrote.now.split('\n\n'), wrote.overview[0]?.text ?? ''])
        check(`new again: ${name} still says "${part}"`, words.includes(part), words.slice(0, 600));
      check(
        `new again: ${name} is still a ${name === 'todo-left-out' ? 'todo' : name}`,
        read.json?.page?.type === (name === 'todo-left-out' ? 'todo' : name),
        read.text.slice(0, 300),
      );
      if (name === 'todo-left-out')
        check(
          'new again: the rewritten todo keeps its tick',
          Object.keys(read.json?.page?.ticks?.done ?? {}).join() === 'restart',
          read.text.slice(0, 300),
        );
    } else {
      if (id === answerTarget) {
        check(
          `new again: ${name} still holds the old build's answer`,
          read.json?.state === 'answered',
          read.text.slice(0, 300),
        );
        const talk = await call(d, 'GET', `/v1/agendas/${id}/talk`);
        const entries = (talk.json?.entries ?? []) as { readonly kind: string; readonly round?: number }[];
        check(
          `new again: the talk of ${name} holds the answer given on the old build`,
          entries.some(entry => entry.kind === 'reply' && entry.round === 1),
          talk.text.slice(0, 300),
        );
        check(
          `new again: the read of ${name} says how much talk there is`,
          read.json?.talk === entries.length + Number(talk.json?.left ?? 0),
          `${String(read.json?.talk)} and ${talk.text.slice(0, 300)}`,
        );
      }
      check(
        `new again: ${name} keeps its page`,
        read.json?.page?.type === (name === 'todo-left-out' ? 'todo' : name),
        read.text.slice(0, 300),
      );
    }
  }
  const listedAgain = await call(d, 'GET', `/v1/agendas?topic=${topicId}`);
  check(
    'new again: lists the agendas',
    listedAgain.status === 200 && (listedAgain.json?.agendas?.length ?? 0) === names.length,
    listedAgain.text.slice(0, 300),
  );
  {
    const todoAgain = await call(d, 'GET', `/v1/agendas/${todoId}`);
    check(
      'new again: the todo keeps both ticks',
      Object.keys(todoAgain.json?.page?.ticks?.done ?? {}).length === 2,
      todoAgain.text.slice(0, 300),
    );
  }
  // The new build shows what the old build wrote as a file of today, and takes that file back.
  for (const id of touched) {
    if (id === undefined) continue;
    const shown = await fy(d, ['agenda', 'show', id, '--yaml']);
    const file = join(root, `${id}-shown-by-new.yaml`);
    await writeFile(file, shown.out);
    check(
      `new again: shows ${id} as a file of today`,
      /^overview:/mu.test(shown.out) && shown.out.includes(REWROTE),
      shown.out,
    );
    const put = await fy(d, ['agenda', 'put', id, '--file', file]);
    check(`new again: takes the file of ${id} back`, put.code === 0, put.err + put.out);
  }
  if (made.has('long-form')) {
    const lf = await call(d, 'GET', `/v1/agendas/${made.get('long-form')}`);
    check(
      'new again: the long form the old build answered reads as answered, page kept',
      lf.json?.state === 'answered' && lf.json?.page?.type === 'long-form',
      lf.text.slice(0, 300),
    );
  }
  if (made.has('form') && rewriteTarget === made.get('form')) {
    const rewritten = await call(d, 'GET', `/v1/agendas/${rewriteTarget}`);
    const put = await call(d, 'PUT', `/v1/agendas/${rewriteTarget}`, {
      etag: rewritten.json.etag,
      item: { ...ITEMS.form, topic: topicId },
    });
    check(
      'new again: an item file put on what the old build rewrote is accepted',
      put.status === 200 && put.json?.changed === true,
      put.text.slice(0, 300),
    );
    const back = await call(d, 'GET', `/v1/agendas/${rewriteTarget}`);
    check('new again: that item has its lines again', back.json?.page?.overview?.length === 1, back.text.slice(0, 300));
  }
  const prev = await call(d, 'GET', `/v1/agendas/${made.get('form') ?? todoId}/previous`);
  check(
    'new again: previous of the rewritten one reads (new version after old)',
    prev.status === 200 || prev.status === 404,
    prev.text.slice(0, 200),
  );
  await d.stop();
} finally {
  await rm(root, { recursive: true, force: true });
}

const failed = results.filter(result => !result.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length === 0 ? 0 : 1);
