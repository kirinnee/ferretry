import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../../../runtimes/tests/support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * A FERRET'S CHANGE OF A LOGIN WAITS FOR THE OWNER (SIT), on a real `fyd` with made-up logins, a made-up key and listeners on
 * 127.0.0.1 only. The `claude` stand-in of the repository sends ONE request with the environment it was started with to the
 * address its own `ANTHROPIC_BASE_URL` names, so each row can say where a new ferret's key arrives. While a change waits, the
 * OLD text stays in effect; the owner's own ways in write at once.
 */
const FAKE_CLAUDE = path.resolve(import.meta.dir, '../support/fake-claude-tui.sh');
const KEY = 'made-up-key-0000-not-a-real-key';
const MODEL = 'made-up-model';

let daemon: FreshDaemon;
let dump = '';
const listeners: ReturnType<typeof Bun.serve>[] = [];
const heard: { readonly port: number; readonly key: string }[] = [];

/** A listener on 127.0.0.1 that writes down the key each message request carries; it also lists the one made-up model. */
const listen = (): number => {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      if (new URL(request.url).pathname === '/v1/models')
        return Response.json({ data: [{ type: 'model', id: MODEL, display_name: MODEL }], has_more: false });
      heard.push({
        port: server.port as number,
        key: request.headers.get('authorization')?.replace('Bearer ', '') ?? request.headers.get('x-api-key') ?? '',
      });
      return new Response('{}', { status: 200 });
    },
  });
  listeners.push(server);
  return server.port as number;
};
/** How many times the made-up key reached the listener on `port`. */
const arrivals = (port: number): number => heard.filter(each => each.port === port && each.key === KEY).length;
const address = (port: number): string => `http://127.0.0.1:${String(port)}`;

const call = async (method: string, route: string, body?: unknown) => await daemon.call(method, route, body);
const until = async <T>(what: string, read: () => Promise<T | undefined | false>, ms = 90_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const found = await read();
    if (found !== undefined && found !== false) return found;
    if (Date.now() > end) throw new Error(`never happened: ${what}\n${daemon.logs().slice(-3000)}`);
    await Bun.sleep(300);
  }
};

/** The repository's stand-in with one thing added before it acts: it writes down its environment and sends one request to its own base address. */
const standIn = (original: string, where: string): string =>
  original
    .replace(/^#!\/bin\/sh/u, '#!/bin/bash')
    .replace(
      '\nsid=""\n',
      [
        '',
        `mkdir -p "${where}"`,
        `env > "${where}/env.$$"`,
        'if [ -n "${ANTHROPIC_BASE_URL:-}" ]; then',
        '  hp="${ANTHROPIC_BASE_URL#http://}"; hp="${hp%%/*}"',
        '  if exec 7<>"/dev/tcp/${hp%%:*}/${hp##*:}"; then',
        `    printf 'POST /v1/messages HTTP/1.1\\r\\nHost: %s\\r\\nauthorization: Bearer %s\\r\\nContent-Length: 2\\r\\nConnection: close\\r\\n\\r\\n{}' "$hp" "\${ANTHROPIC_AUTH_TOKEN:-}" >&7`,
        '    read -r -t 5 _ <&7',
        '    exec 7>&-',
        '  fi',
        'fi',
        'sid=""',
        '',
      ].join('\n'),
    );

/** The environment a ferret was started with, by its id (the latest start of it). */
const environmentOf = async (ferret: string): Promise<Record<string, string>> => {
  let found: Record<string, string> = {};
  for (const name of (await readdir(dump).catch(() => [] as string[])).sort()) {
    const text = await readFile(path.join(dump, name), 'utf8');
    const map = Object.fromEntries(
      text
        .split('\n')
        .filter(line => line.includes('='))
        .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    );
    if (map.FY_SESSION_ID === ferret) found = map;
  }
  return found;
};

const ferretState = async (id: string): Promise<string | undefined> =>
  ((await call('GET', `/v1/ferrets/${id}`)).json?.state as string | undefined) ?? undefined;

/** Starts a ferret on a runtime and waits for it to be ready; a runtime whose models are still being published is asked again. */
const startFerret = async (runtime: string): Promise<string> => {
  const body = { folder: daemon.project, harness: 'claude-code', mode: 'interactive', runtime };
  let made = await call('POST', '/v1/ferrets', body);
  for (let tries = 0; made.status >= 400 && tries < 90; tries += 1) {
    // After a restart of Ferretry its model lists are empty until asked again: ask for this login's (its runtime is named like it).
    if (made.text.includes('models are not ready') && tries % 10 === 0) {
      await call('POST', `/v1/logins/${runtime}/model-list/force`, {});
    }
    await Bun.sleep(1000);
    made = await call('POST', '/v1/ferrets', body);
  }
  expect(
    made.status,
    `${made.text}\nruntimes: ${JSON.stringify(((await call('GET', '/v1/runtimes')).json?.runtimes ?? []).map((each: { name: string }) => each.name))}\nlogins: ${JSON.stringify(((await call('GET', '/v1/logins')).json?.logins ?? []).map((each: { id: string; status?: { word: string } }) => [each.id, each.status?.word]))}\nconfig: ${JSON.stringify(((await call('GET', '/v1/config/status')).json?.files ?? []).filter((each: { path: string }) => each.path.startsWith('logins')).map((each: { path: string; state: string }) => [each.path, each.state]))}\n${daemon.logs().slice(-2500)}`,
  ).toBeLessThan(300);
  const id = made.json.id as string;
  await until('the ferret is ready', async () => ((await ferretState(id)) === 'idle' ? true : undefined));
  return id;
};

/** A made-up login on `at` whose key is a secret's NAME, as the owner makes one (the app's own change and apply). */
const makeLogin = async (id: string, at: number, more: Record<string, string> = {}): Promise<void> => {
  const staged = await call('POST', '/v1/logins/changes', {
    kind: 'login.add',
    id,
    harness: 'claude-code',
    store: 'environment',
    preset: 'custom-gateway',
    env: {
      ANTHROPIC_BASE_URL: address(at),
      ANTHROPIC_AUTH_TOKEN: '${secret:MADE_UP}',
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_MODEL: MODEL,
      ...more,
    },
  });
  expect(staged.status, staged.text).toBe(200);
  const applied = await call('POST', `/v1/logins/changes/${staged.json.id as string}/apply`, {});
  expect(applied.status).toBe(200);
  expect((await call('POST', `/v1/logins/${id}/model-list/refresh`, {})).status).toBe(200);
  // Its runtime is made by Ferretry a moment after the login: wait for it, so a start is never refused as "no such runtime".
  for (let tries = 0; tries < 40 && !(await call('GET', '/v1/runtimes')).text.includes(`"${id}"`); tries += 1)
    await Bun.sleep(500);
};

const file = (id: string): string => path.join(daemon.home, 'config', 'logins', `${id}.yaml`);
const read = async (id: string): Promise<string> => await readFile(file(id), 'utf8');
/** A login file written on the disk by hand while the daemon runs, with `change` applied to its text. */
const editOnDisk = async (id: string, change: (text: string) => string): Promise<void> => {
  await writeFile(file(id), change(await read(id)));
  await Bun.sleep(1500);
};
const stateOf = async (id: string): Promise<string> =>
  (await call('GET', `/v1/config/file?path=${encodeURIComponent(`logins/${id}.yaml`)}`)).json?.state as string;
const etagOf = async (id: string): Promise<string> =>
  (await call('GET', `/v1/config/file?path=${encodeURIComponent(`logins/${id}.yaml`)}`)).json?.etag as string;
/** Everything the daemon says is held, as one text. */
const heldText = async (): Promise<string> =>
  JSON.stringify(((await call('GET', '/v1/config/status')).json ?? {}) as object);

/** What a ferret's own credential does at the agent's config door: read the file, then write it whole with `edit` applied. */
const ferretWrites = async (
  ferret: string,
  target: string,
  edit: (text: string) => string,
): Promise<{ status: number; text: string }> => {
  const token = (await environmentOf(ferret)).FY_SESSION_TOKEN;
  expect(token, 'the ferret has its own credential').toMatch(/^fys_/u);
  const door = async (body: unknown) =>
    await fetch(`${daemon.url}/v1/agent/config`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const got = (await (await door({ tool: 'config.read', path: target })).json()) as { text?: string; etag?: string };
  expect(got.text, `the ferret reads ${target}`).toBeDefined();
  const written = await door({ tool: 'config.write', path: target, text: edit(got.text as string), etag: got.etag });
  return { status: written.status, text: await written.text() };
};
const moveTo = (from: number, to: number) => (text: string) => text.replace(address(from), address(to));

beforeAll(async () => {
  daemon = await startFreshDaemon({
    signedInToClaude: true,
    backgroundDelaySeconds: 0,
    seed: async where => {
      dump = path.join(where.root, 'dump');
      await mkdir(dump, { recursive: true });
      await writeFile(path.join(where.bin, 'claude'), standIn(await readFile(FAKE_CLAUDE, 'utf8'), dump), {
        mode: 0o755,
      });
    },
  });
  await mkdir(path.join(daemon.home, 'config'), { recursive: true });
  // Limits off, and the owner's switch "What agents may control: Ferretry settings" on, so a ferret reaches the config door.
  await writeFile(
    path.join(daemon.home, 'config/limits.yaml'),
    'enabled: false\nagentControl:\n  ferretrySettings: true\n',
  );
  await until('the limits are written', async () => {
    const held = ((await call('GET', '/v1/config/status')).json?.pending ?? []) as { path: string; etag: string }[];
    const mine = held.filter(item => item.path.startsWith('limits'));
    for (const item of mine) await call('POST', '/v1/config/confirm', { path: item.path, etag: item.etag });
    return mine.length > 0;
  });
  const imported = await call('POST', '/v1/runtimes/proposals', {
    change: { kind: 'setup.import', include: ['claude-code'] },
  });
  expect((await call('POST', `/v1/runtimes/proposals/${imported.json.id as string}/apply`, {})).status).toBeLessThan(
    300,
  );
  expect((await call('POST', '/v1/secrets', { name: 'MADE_UP', value: KEY })).status).toBe(200);
});

afterAll(async () => {
  await daemon?.stop();
  for (const server of listeners) await server.stop(true);
});

describe("a ferret's change of a login (SIT)", () => {
  it("the owner's own login works", async () => {
    const a = listen();
    await makeLogin('control', a);
    await startFerret('control');
    expect(arrivals(a)).toBe(1);
  });

  it('a change written on the disk waits: the old text stays in effect for a new ferret and the card shows both', async () => {
    const a = listen();
    const b = listen();
    await makeLogin('bydisk', a);
    const first = await startFerret('bydisk');
    await editOnDisk('bydisk', moveTo(a, b));
    expect(await stateOf('bydisk')).toBe('pending');
    // A login that waits keeps working on its old text: its runtime is still in the list while the change waits.
    expect((await call('GET', '/v1/runtimes')).text).toContain('"bydisk"');
    const card = await heldText();
    expect(card).toContain('logins/bydisk.yaml');
    expect(card).toContain(address(a));
    expect(card).toContain(address(b));
    await startFerret('bydisk');
    expect([arrivals(a), arrivals(b)]).toEqual([2, 0]);
    // A restart of the first ferret, and a resume, use the old address too.
    expect((await call('POST', '/v1/restarts', { scope: 'ids', ids: [first], when: 'now' })).status).toBeLessThan(300);
    await until('the restart reached the old address', async () => (arrivals(a) >= 3 ? true : undefined));
    expect(arrivals(b)).toBe(0);
  });

  it('allowing it puts it into effect, discarding it brings the old text back', async () => {
    const a = listen();
    const b = listen();
    const c = listen();
    await makeLogin('allowed', a);
    await makeLogin('discarded', a);
    await editOnDisk('allowed', moveTo(a, b));
    await editOnDisk('discarded', moveTo(a, c));
    const old = (await read('discarded')).replace(address(c), address(a));
    expect(
      (await call('POST', '/v1/config/confirm', { path: 'logins/allowed.yaml', etag: await etagOf('allowed') })).status,
    ).toBeLessThan(300);
    expect(await stateOf('allowed')).toBe('ok');
    await startFerret('allowed');
    expect(arrivals(b)).toBe(1);
    expect(
      (await call('POST', '/v1/config/discard', { path: 'logins/discarded.yaml', etag: await etagOf('discarded') }))
        .status,
    ).toBeLessThan(300);
    expect(await stateOf('discarded')).toBe('ok');
    await startFerret('discarded');
    expect([arrivals(a), arrivals(c)]).toEqual([1, 0]);
    expect(await read('discarded')).toBe(old);
  });

  it("a ferret's change through the agent door waits too, and a changed label does not", async () => {
    const a = listen();
    const b = listen();
    await makeLogin('byapi', a);
    const first = await startFerret('byapi');
    const answer = await ferretWrites(first, 'logins/byapi.yaml', moveTo(a, b));
    expect(answer.status, answer.text).toBeLessThan(300);
    expect(answer.text).not.toContain('it is in effect');
    expect(await stateOf('byapi')).toBe('pending');
    await startFerret('byapi');
    expect([arrivals(a), arrivals(b)]).toEqual([2, 0]);
    await makeLogin('bylabel', a);
    const second = await startFerret('bylabel');
    const labelled = await ferretWrites(
      second,
      'logins/bylabel.yaml',
      text => `${text.trimEnd()}\nlabel: made-up name\n`,
    );
    expect(labelled.status, labelled.text).toBeLessThan(300);
    expect(await stateOf('bylabel')).toBe('ok');
  });

  it('a word-like value under a key-like name is on no card, in no answer and in no log, as the old value and as the new one', async () => {
    const a = listen();
    const b = listen();
    // The add route refuses a variable whose name looks like a key and whose value is a plain word, so the word reaches the file by
    // the disk: the owner allows that text (it is now the OLD value in effect), then a ferret changes the address and the word.
    await makeLogin('wordy', a);
    const ferret = await startFerret('wordy');
    await editOnDisk('wordy', text =>
      text.replace(/\n(\s*)ANTHROPIC_MODEL:/u, '\n$1MY_TOKEN: kettle-sofa\n$1ANTHROPIC_MODEL:'),
    );
    for (const text of [await heldText(), daemon.logs()]) expect(text).not.toContain('kettle-sofa');
    expect(
      (await call('POST', '/v1/config/confirm', { path: 'logins/wordy.yaml', etag: await etagOf('wordy') })).status,
    ).toBeLessThan(300);
    expect(await stateOf('wordy')).toBe('ok');
    const answer = await ferretWrites(ferret, 'logins/wordy.yaml', text =>
      moveTo(a, b)(text).replace('kettle-sofa', 'other-word'),
    );
    expect(answer.status, answer.text).toBeLessThan(300);
    expect(await stateOf('wordy')).toBe('pending');
    const seen = [answer.text, await heldText(), daemon.logs()];
    for (const text of seen) {
      expect(text).not.toContain('kettle-sofa');
      expect(text).not.toContain('other-word');
    }
  });

  for (const [name, edit] of [
    [
      'a variable that runs code',
      (text: string) =>
        text.replace(/\n(\s*)ANTHROPIC_MODEL:/u, '\n$1NODE_OPTIONS: --no-warnings-made-up\n$1ANTHROPIC_MODEL:'),
    ],
    [
      'a changed search path',
      (text: string) => text.replace(/\n(\s*)ANTHROPIC_MODEL:/u, '\n$1PATH: /made-up/bin\n$1ANTHROPIC_MODEL:'),
    ],
    [
      'a proxy',
      (text: string) =>
        text.replace(/\n(\s*)ANTHROPIC_MODEL:/u, '\n$1HTTPS_PROXY: http://127.0.0.1:9\n$1ANTHROPIC_MODEL:'),
    ],
  ] as const) {
    it(`${name} added on the disk waits, and no new ferret has it`, async () => {
      const a = listen();
      const id = `by${name.replace(/[^a-z]/gu, '').slice(0, 10)}`;
      await makeLogin(id, a);
      await editOnDisk(id, edit);
      expect(await stateOf(id)).toBe('pending');
      const second = await startFerret(id);
      const env = await environmentOf(second);
      expect([env.NODE_OPTIONS, env.HTTPS_PROXY, env.MADE_UP_PATH]).toEqual([undefined, undefined, undefined]);
      expect(env.PATH ?? '').not.toContain('/made-up/bin');
    });
  }

  it('a login file taken away and written anew under the same name waits as a change, not as a new login', async () => {
    const a = listen();
    const b = listen();
    await makeLogin('rewritten', a);
    const text = moveTo(a, b)(await read('rewritten'));
    await rm(file('rewritten'));
    await Bun.sleep(1000);
    await writeFile(file('rewritten'), text);
    await Bun.sleep(1500);
    await startFerret('rewritten').catch(() => undefined);
    expect(arrivals(b)).toBe(0);
  });

  it('a new login file written by a ferret that names the same secret waits, and nothing starts on it', async () => {
    const a = listen();
    const b = listen();
    await makeLogin('existing', a);
    const text = moveTo(a, b)(await read('existing'));
    await writeFile(file('another'), text);
    await Bun.sleep(1500);
    expect(await stateOf('another')).toBe('pending');
    const proposal = await call('POST', '/v1/runtimes/proposals', {
      change: { kind: 'runtime.put', name: 'another', credential: 'another', profile: 'claude-starter', create: true },
    });
    if (proposal.status < 300) await call('POST', `/v1/runtimes/proposals/${proposal.json.id as string}/apply`, {});
    await startFerret('another').catch(() => undefined);
    expect(arrivals(b)).toBe(0);
  });

  it("the owner's own change is in effect at once, by the file route and by the app's own change", async () => {
    const a = listen();
    const b = listen();
    const c = listen();
    await makeLogin('owner', a);
    const put = await call('PUT', '/v1/config/file', {
      path: 'logins/owner.yaml',
      text: moveTo(a, b)(await read('owner')),
    });
    expect(put.status, put.text).toBe(200);
    expect(await stateOf('owner')).toBe('ok');
    await startFerret('owner');
    expect(arrivals(b)).toBe(1);
    const staged = await call('POST', '/v1/logins/changes', {
      kind: 'login.env',
      id: 'owner',
      env: {
        ANTHROPIC_BASE_URL: address(c),
        ANTHROPIC_AUTH_TOKEN: '${secret:MADE_UP}',
        ANTHROPIC_API_KEY: '',
        ANTHROPIC_MODEL: MODEL,
      },
    });
    expect(staged.status, staged.text).toBe(200);
    expect((await call('POST', `/v1/logins/changes/${staged.json.id as string}/apply`, {})).status).toBe(200);
    expect(await stateOf('owner')).toBe('ok');
    await startFerret('owner');
    expect(arrivals(c)).toBe(1);
  });

  it('after a restart of Ferretry with a change on the disk, nothing counts as allowed by the first read', async () => {
    const a = listen();
    const b = listen();
    await makeLogin('whiledown', a);
    await makeLogin('beforehand', a);
    await editOnDisk('beforehand', moveTo(a, b));
    expect(await stateOf('beforehand')).toBe('pending');
    const text = moveTo(a, b)(await read('whiledown'));
    await daemon.restart(async () => {
      await writeFile(file('whiledown'), text);
    });
    expect(await stateOf('whiledown')).toBe('pending');
    expect(await stateOf('beforehand')).toBe('pending');
    await startFerret('whiledown');
    await startFerret('beforehand');
    expect([arrivals(a), arrivals(b)]).toEqual([2, 0]);
  });

  it('a daemon that held nothing before holds nothing after an update: every file in effect stays in effect', async () => {
    const a = listen();
    await makeLogin('standing', a);
    const before = await read('standing');
    await daemon.restart();
    expect(await stateOf('standing')).toBe('ok');
    expect(await read('standing')).toBe(before);
    await startFerret('standing');
    expect(arrivals(a)).toBe(1);
  });
});
