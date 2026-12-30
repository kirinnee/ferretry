import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';

/**
 * TWO FERRETS THE DAEMON STARTED ITSELF, in one registered folder (a REAL `fyd` on an empty home, the repository's fake `claude`, the REAL `fy`
 * with the bearer each ferret was given). Their records carry the project of the folder the daemon wrote at the start; nothing is written into them by hand. The second is
 * told of the first one's topic and of its like item, and its own item goes on that topic. A third works in another project.
 */
setDefaultTimeout(240_000);

/** The real `fy`, run as a program. */
const FY_COMMAND: readonly string[] = [process.execPath, join(import.meta.dir, '../../../../../cli/bin/fy.ts')];

let daemon: FreshDaemon;
let bakery = '';
const bearers: Record<string, string> = {};

const until = async <T>(what: string, read: () => Promise<T | undefined>, ms = 90_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const found = await read();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`${what} did not come: ${daemon.logs().slice(-3000)}`);
    await Bun.sleep(300);
  }
};
const fy = async (who: string, args: readonly string[]) => {
  const child = Bun.spawn([...FY_COMMAND, ...args], {
    cwd: daemon.project,
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: daemon.userHome,
      FY_HOME: daemon.home,
      FY_URL: daemon.url,
      LANG: 'C.UTF-8',
      ...(who === 'owner' ? {} : { FY_SESSION_ID: who, FY_SESSION_TOKEN: bearers[who] ?? '' }),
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
  return { out, err, code };
};
const ran = async (who: string, ...args: string[]): Promise<string> => {
  const done = await fy(who, args);
  expect([args.join(' '), done.code, done.code === 0 ? '' : done.err]).toEqual([args.join(' '), 0, '']);
  return done.out;
};
const written = async (name: string, text: string): Promise<string> => {
  const path = join(daemon.root, name);
  await writeFile(path, text);
  return path;
};
const topic = async (who: string, title: string): Promise<string> =>
  /#(T\d+)/u.exec(
    await ran(
      who,
      'topic',
      'new',
      '--file',
      await written(
        'topic.yaml',
        `title: ${title}\npremise: What ${title} is about.\ntabs:\n  - { id: status, title: Status, type: status, body: "Not begun." }\n`,
      ),
    ),
  )?.[1] ?? '';
const item = async (on: string, title: string, about = 'The second shop opens in May.'): Promise<string> =>
  await written(
    'item.yaml',
    `type: got-it\ntopic: ${on}\ntitle: ${title}\noverview:\n  - { label: Context, text: "${about}" }\nnow: "It is measured."\ntabs: not-needed\nafter: Nothing more.\n`,
  );
/** Starts a ferret as the app and `fy new` do, and waits for the bearer its fake harness was handed. */
const start = async (folder: string, more: Readonly<Record<string, string>> = {}): Promise<string> => {
  const started = await daemon.call('POST', '/v1/ferrets', {
    folder,
    harness: 'claude-code',
    mode: 'interactive',
    prompt: 'Look after the shop',
    ...more,
  });
  expect(started.status, `${started.text}\n${daemon.logs().slice(-3000)}`).toBe(201);
  const id = (started.json.id ?? started.json.ferret?.id) as string;
  bearers[id] = await until(
    `the bearer of ${id}`,
    async () => (await readFile(join(daemon.userHome, `bearer-${id}`), 'utf8').catch(() => '')).trim() || undefined,
  );
  return id;
};

beforeAll(async () => {
  daemon = await startFreshDaemon({
    signedInToClaude: true,
    seed: async ({ bin }) => {
      await rename(join(bin, 'claude'), join(bin, 'claude-screen'));
      await writeFile(
        join(bin, 'claude'),
        `#!/bin/sh\numask 077\n[ -z "\${FY_SESSION_TOKEN:-}" ] || printf '%s' "$FY_SESSION_TOKEN" >"$HOME/bearer-$FY_SESSION_ID"\nexec '${bin}/claude-screen' "$@"\n`,
        { mode: 0o755 },
      );
    },
  });
  for (const [path, text] of [
    ['limits.yaml', 'enabled: false\n'],
    ['plugins.yaml', 'work: on\n'],
  ] as const) {
    const read = await daemon.call('GET', `/v1/config/file?path=${path}`);
    const put = await daemon.call('PUT', '/v1/config/file', {
      path,
      text,
      ...(read.json?.etag === undefined ? {} : { etag: read.json.etag }),
    });
    expect(put.status, put.text).toBe(200);
  }
  await daemon.restart();
  await until('the settled daemon', async () =>
    (await daemon.call('GET', '/v1/ferrets')).status === 200 ? true : undefined,
  );
  const staged = await daemon.call('POST', '/v1/runtimes/proposals', {
    change: { kind: 'setup.import', include: ['claude-code'] },
  });
  expect(staged.status, staged.text).toBe(200);
  const applied = await daemon.call('POST', `/v1/runtimes/proposals/${staged.json.id as string}/apply`, {});
  expect(applied.status, applied.text).toBe(200);
  bakery = join(daemon.root, 'bakery');
  await mkdir(bakery);
  for (const folder of [daemon.project, bakery]) await ran('owner', 'project', 'add', folder);
});
afterAll(async () => await daemon?.stop());

describe('two ferrets started in one registered folder', () => {
  it('share its topics and are told of a like item, and carry one project in their records; one of another project does not', async () => {
    const [amber, birch, cedar] = [await start(daemon.project), await start(daemon.project), await start(bakery)];
    const stamp = async (id: string): Promise<unknown> =>
      JSON.parse(await readFile(join(daemon.home, 'state/ferrets', id, 'ferret.json'), 'utf8')).projectId;
    expect(await stamp(amber)).toEqual(expect.any(String));
    expect(await stamp(birch)).toBe(await stamp(amber));
    expect(await stamp(cedar)).toEqual(expect.any(String));
    expect(await stamp(cedar)).not.toBe(await stamp(amber));

    const shop = await topic(amber, 'Second shop');
    const needs = /\b(A\d+)\b/u.exec(
      await ran(amber, 'agenda', 'add', '--file', await item(shop, 'Second shop needs')),
    )?.[1];
    expect(await ran(birch, 'agenda', 'all')).toContain('Second shop');
    const notes = await topic(birch, 'Notes of the week');
    const like = await fy(birch, ['agenda', 'add', '--file', await item(notes, 'Second shop needs')]);
    expect([like.code === 0, like.err]).toEqual([
      false,
      expect.stringContaining(`^${needs ?? ''} «Second shop needs»`),
    ]);
    await ran(birch, 'agenda', 'add', '--file', await item(shop, 'Colour of the awning', 'Two cloths were sent.'));

    expect(await ran(cedar, 'agenda', 'all')).not.toContain('Second shop');
    expect(
      (await fy(cedar, ['agenda', 'add', '--file', await item(shop, 'Flour for bread', 'Ten sacks a week.')])).code,
    ).not.toBe(0);
  });

  it('a ferret started as the Warden starts its own (its label, a scratch folder, no parent) shares none, and neither does its helper in the registered folder', async () => {
    const dawn = await start(daemon.project);
    const till = await topic(dawn, 'New till');
    const scratch = await mkdtemp(join(tmpdir(), 'fy-watch-'));
    try {
      const watcher = await start(scratch, { label: 'fleet-warden' });
      const wren = await start(daemon.project, { parent: watcher, label: 'fleet-warden' });
      for (const id of [watcher, wren]) {
        expect(await ran(id, 'agenda', 'all')).not.toContain('New till');
        const put = await fy(id, ['agenda', 'add', '--file', await item(till, 'Drawer of the till')]);
        expect([id, put.code === 0]).toEqual([id, false]);
        const closed = await fy(id, ['topic', 'close', till, '--why', 'one till']);
        expect([id, closed.code === 0]).toEqual([id, false]);
      }
      // One of the folder itself, started beside them, is told of it.
      expect(await ran(await start(daemon.project), 'agenda', 'all')).toContain('New till');
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
});
