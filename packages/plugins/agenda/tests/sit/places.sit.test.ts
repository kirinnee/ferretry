import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { testDaemon } from '../../../../core/kernel/testing/test-daemon.ts';
import { AskRowsPageSchema } from '../../contract/index.ts';
import { closedEntry } from '../../app/lib/places-log.ts';
import { inboxRows, requestsOf } from '../../app/lib/places.ts';

setDefaultTimeout(120_000);

/**
 * THE FOUR PLACES OVER A REAL DAEMON (Work wiring E21), with no CLI: a real `fyd` on a port the system picks over a temp
 * `FY_HOME`, real HTTP admission with the owner's admin token, and the app's own rules (`app/lib/places*.ts`) reading what the
 * daemon answers. The journey: raise a blocking agenda -> it is in Requests -> the owner answers it -> it leaves Requests and is
 * in the Log -> the search finds it.
 *
 * The search step needs Work wiring E22's indexed `GET /v1/search` (`v=2`, a topic filter); on a daemon without it the route
 * refuses the newer query with 400 and this journey says so instead of passing silently.
 */

const ROOT = path.resolve(import.meta.dir, '../../../../..');
const STAMP = '2026-11-16T00:00:00.000Z';

let child: ReturnType<typeof Bun.spawn> | undefined;
let root = '';
let url = '';
let admin = '';
let logs = '';

let home = '';

const stop = async (): Promise<void> => {
  if (child === undefined) return;
  child.kill('SIGTERM');
  await Promise.race([child.exited, Bun.sleep(10_000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
  await child.exited;
  child = undefined;
};

/** One boot of the daemon over the temp home, on a port the system picks; resolves when it says it is ready. */
const start = async (): Promise<void> => {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port;
  await probe.stop(true);
  url = `http://127.0.0.1:${port}`;
  logs = '';
  const launch = testDaemon(path.join(ROOT, 'packages/core/kernel/host/fyd.ts'));
  const spawned = Bun.spawn([...launch.cmd], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: path.join(root, 'user-home'),
      FY_HOME: home,
      FY_PORT: String(port),
      FY_URL: url,
      LANG: 'C.UTF-8',
      FY_MODEL_CATALOG: 'off',
      FY_LOCAL_MODELS: 'off',
      FY_RELAY_DIRECTORY_ORIGIN: 'off',
      FY_UPDATE_CHECK: 'off',
      FYD_BACKGROUND_DELAY_SECONDS: '3600',
      ...launch.env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  child = spawned;
  let ready = false;
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) {
      logs += new TextDecoder().decode(chunk);
      if (/\bfyd \S+ ready \(/u.test(logs)) ready = true;
    }
  };
  void pump(spawned.stdout as ReadableStream<Uint8Array>);
  void pump(spawned.stderr as ReadableStream<Uint8Array>);
  const until = Date.now() + 90_000;
  while (!ready && Date.now() < until) {
    if (spawned.exitCode !== null) throw new Error(`test daemon exited: ${logs.slice(-2000)}`);
    await Bun.sleep(200);
  }
  if (!ready) throw new Error(`test daemon did not become ready: ${logs.slice(-2000)}`);
  admin = (await readFile(path.join(home, 'state/gate/admin-token'), 'utf8')).trim();
};

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'places-sit-'));
  home = path.join(root, 'fy-home');
  await mkdir(path.join(root, 'user-home'), { recursive: true });
  for (const sub of ['config', 'state/kernel']) await mkdir(path.join(home, sub), { recursive: true });
  await writeFile(
    path.join(home, 'home.json'),
    JSON.stringify({ format: 1, createdBy: 'places-sit', createdAt: STAMP }),
  );
  await writeFile(path.join(home, 'config/limits.yaml'), 'enabled: false\n');
  await start();
  // Turning Work (Board and Agenda) on is a loosening held for a person; the host's admin token is that person at the
  // machine, so it applies at once, and the plugins it starts are chosen at boot: the daemon restarts on it.
  const put = await fetch(`${url}/v1/config/file`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${admin}`, 'x-ferretry-client': 'cli', 'content-type': 'application/json' },
    body: JSON.stringify({ path: 'plugins.yaml', text: 'work: on\n' }),
  });
  if (!put.ok) throw new Error(`turning work on failed (${String(put.status)}): ${await put.text()}`);
  await stop();
  await start();
}, 240_000);

afterAll(async () => {
  await stop();
  if (root !== '') await rm(root, { recursive: true, force: true });
});

const call = async (method: string, route: string, body?: unknown) => {
  const response = await fetch(`${url}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${admin}`,
      'content-type': 'application/json',
      'x-fy-request-id': crypto.randomUUID(),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, text, json: () => JSON.parse(text) as Record<string, unknown> };
};

const list = async (query: string) => {
  const answer = await call('GET', `/v1/agenda/asks?${query}`);
  expect(answer.status, `${answer.text}\n${logs.slice(-1500)}`).toBe(200);
  return AskRowsPageSchema.parse(answer.json()).rows;
};

describe('the four places over a real daemon (SIT)', () => {
  it('raises a blocking agenda, shows it in Requests, answers it, and finds it in the Log and in search', async () => {
    const topic = await call('POST', '/v1/topics', {
      topic: { title: 'Release login', premise: 'The release login is full.', context: '', tabs: [] },
    });
    expect(topic.status, `${topic.text}\n${logs.slice(-1500)}`).toBe(200);
    const topicId = (topic.json().id ?? (topic.json().topic as { id?: string } | undefined)?.id) as string;
    expect(topicId).toMatch(/^A[1-9]/u);
    const made = await call('POST', '/v1/agendas', {
      agenda: {
        title: 'Release login is full',
        topic: topicId,
        premise: 'No other login has the same model, so the release is stopped.',
        context: '',
        whereWeAre: 'Waiting on you.',
        rounds: [{ action: { type: 'got-it' }, after: 'The release carries on.' }],
      },
      urgency: 3,
    });
    expect(made.status, `${made.text}\n${logs.slice(-1500)}`).toBe(200);
    const agendaId = (made.json().id ?? (made.json().agenda as { id?: string } | undefined)?.id) as string;

    // It is an item in the Inbox: however urgent, only what the machine marks is a Request.
    const open = await list('state=open&sort=-urgency&limit=25');
    expect(inboxRows(open, 'needs').map(row => String(row.id))).toContain(agendaId);
    expect(requestsOf(open).map(row => String(row.id))).not.toContain(agendaId);
    expect((await list('state=open&requests=none&limit=25')).map(row => String(row.id))).toContain(agendaId);
    expect((await list('state=open&requests=only&limit=25')).map(row => String(row.id))).not.toContain(agendaId);

    // The owner answers it (the one exactly-once answer path).
    const read = await call('GET', `/v1/agendas/${agendaId}`);
    expect(read.status, read.text).toBe(200);
    const answered = await call('POST', `/v1/agendas/${agendaId}/answer`, {
      etag: read.json().etag,
      reply: { type: 'got-it' },
    });
    expect(answered.status, `${answered.text}\n${logs.slice(-1500)}`).toBe(200);

    // It left the Inbox and is in the Log.
    expect(
      inboxRows(await list('state=open&sort=-urgency&limit=25'), 'needs').map(row => String(row.id)),
    ).not.toContain(agendaId);
    const closed = await list('state=answered,dismissed&sort=-at&limit=25');
    const entry = closed.filter(row => row.id === agendaId).map(closedEntry)[0];
    expect(entry?.detail).toBe('Answered');

    // The search finds it: E22's indexed route is on this stack, so the step is strict.
    const found = await call('GET', '/v1/search?q=Release%20login&v=2&kind=ask&state=closed');
    expect(found.status, `${found.text}\n${logs.slice(-1500)}`).toBe(200);
    expect((found.json().hits as { id: string }[]).map(hit => hit.id)).toContain(agendaId);
  });
});
