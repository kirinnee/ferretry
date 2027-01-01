import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HELPER, LEAD, STRANGER, WORKER, workerComputer, type WorkerComputer } from './support/worker-computer.ts';

/**
 * WEB PAGES ON A WORKER COMPUTER, WHOLE (`support/worker-computer.ts`): the ferret's `fy`, its ordinary browser tools, and there the real browser
 * program with a real Chrome whose sandbox stands. The site is one that the worker reaches.
 */
setDefaultTimeout(120_000);

const PROGRAM = join(import.meta.dir, '../../../plugins/browsers/daemon/worker/main.ts');
const ALL = ['run', 'terminal', 'page'];
const VALUE = 'correct-horse-battery-1979';
let it: WorkerComputer;
let site: ReturnType<typeof Bun.serve>;
let home = '';
const asked: string[] = [];

const fy = async (ferret: string, ...words: string[]) => await it.daemon.fy(ferret, words);
const address = (path: string): string => new URL(path, site.url).href;
const open = async (name: string, path = '/', ferret = LEAD) =>
  await fy(ferret, 'remote', 'open', 'office-box', address(path), '--name', name);
const read = async (name: string, ferret = LEAD) => await fy(ferret, 'browser', 'page', 'read', name);
const folders = (): readonly string[] => {
  const all = join(home, 'state/pages');
  return existsSync(all) ? readdirSync(all).flatMap(own => readdirSync(join(all, own))) : [];
};
const yes = async (allows: readonly string[] = ALL) => {
  await it.ask();
  expect(await it.sayYes(it.passkey, allows)).toMatchObject({ kind: 'allowed' });
};
const end = async () => await it.person('DELETE', `/v1/worker-access/grants/${WORKER}/${LEAD}`);

beforeAll(async () => {
  site = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: request => {
      asked.push(new URL(request.url).pathname + new URL(request.url).search);
      const who = request.headers.get('cookie') ?? 'nobody';
      const headers: Record<string, string> = { 'content-type': 'text/html' };
      if (new URL(request.url).pathname === '/in') headers['set-cookie'] = 'who=guest; Path=/';
      return new Response(`<title>Wiki</title><input id="q" aria-label="Find"><p>you are ${who}</p>`, { headers });
    },
  });
  home = mkdtempSync(join(tmpdir(), 'fyw-pages-'));
  const program = join(home, 'fyd-browser-worker');
  writeFileSync(program, `#!/bin/sh\nexec '${process.execPath}' '${PROGRAM}' "$@"\n`, { mode: 0o755 });
  it = await workerComputer({ FYW_BROWSER_PROGRAM: program, FYW_STATE: join(home, 'state') });
  const can = async () => JSON.stringify((await it.view()).workers);
  await it.until(`pages open there, and not ${await can()}`, async () => (await can()).includes('"page"'));
});
afterAll(async () => {
  await it?.dispose();
  await site?.stop(true);
  rmSync(home, { recursive: true, force: true });
});

describe('a web page on a worker computer', () => {
  test('under a yes for commands alone there is none', async () => {
    await yes(['run']);
    const refused = await open('early');
    expect([refused.code, refused.err]).toEqual([1, expect.stringContaining('covers no web pages')]);
    expect(folders()).toEqual([]);
    await end();
  });

  test('the ferret uses it as any page of its own, its helper shares the sign-in, a stranger has nothing', async () => {
    await yes();
    const opened = await open('wiki', '/in');
    expect([opened.code, opened.err]).toEqual([0, '']);
    expect(opened.out).toContain('%browser:wiki is open on office-box');
    expect((await open('second')).code).toBe(0);
    expect((await read('second')).out).toContain('you are who=guest');
    expect((await fy(LEAD, 'browser', 'page', 'list')).out).toContain('on-office-box');
    expect(folders()).toHaveLength(1);

    expect((await open('wiki', '/', HELPER)).code).toBe(0);
    expect((await read('wiki', HELPER)).out).toContain('you are who=guest');
    expect(folders()).toHaveLength(1);

    expect((await open('wiki', '/', STRANGER)).code).toBe(1);
    expect((await read('second', STRANGER)).code).not.toBe(0);
    expect((await open('wiki')).err).toContain('already has a browser page named wiki');
  });

  test('no stored secret goes there: not in an address, not in a text, not as an address writes it', async () => {
    const stored = await it.daemon.call('POST', '/v1/secrets', { name: 'WIKI_KEY', value: VALUE });
    expect(stored.status).toBe(200);
    const before = asked.length;
    for (const words of [
      ['remote', 'open', 'office-box', address(`/?k=${VALUE}`), '--name', 'third'],
      ['remote', 'open', 'office-box', address(`/?k=${VALUE.replaceAll('-', '%2D')}`), '--name', 'third'],
      ['browser', 'page', 'navigate', 'second', address(`/?k=${VALUE}`)],
      ['browser', 'page', 'type', 'second', '#q', `so ${VALUE}`],
    ]) {
      const refused = await fy(LEAD, ...words);
      expect([words[2], refused.code === 0]).toEqual([words[2], false]);
      expect(refused.err + refused.out).toContain('WIKI_KEY');
      expect(refused.err + refused.out).not.toContain(VALUE);
    }
    expect(asked.slice(before)).toEqual([]);
    const plain = await fy(LEAD, 'browser', 'page', 'type', 'second', '#q', 'plain words');
    expect([plain.code, plain.err]).toEqual([0, '']);
  });

  test('what it was opened at is written down by its host alone; End closes it and nothing stays there', async () => {
    const rows = async () =>
      (await it.person('GET', `/v1/worker-access/workers/${WORKER}/commands`)).rows as {
        page?: string;
        end?: { kind: string };
      }[];
    expect((await rows())[0]?.page).toBe(new URL(site.url).host);
    expect(JSON.stringify(await rows())).not.toContain('/in');
    await end();
    await it.until('its folder is gone', () => folders().length === 0, 20_000);
    await it.until(
      'it is closed here',
      async () => !(await fy(LEAD, 'browser', 'page', 'list')).out.includes('office-box'),
      20_000,
    );
    expect((await rows()).filter(row => row.page !== undefined && row.end === undefined)).toEqual([]);
    const log = readFileSync(join(it.daemon.home, `state/worker-access/pages/${WORKER}.jsonl`), 'utf8');
    expect(log).toContain(new URL(site.url).host);
    expect(log).not.toContain(VALUE);

    // A new yes begins with nothing of the old one.
    await yes();
    await open('again');
    expect((await read('again')).out).toContain('you are nobody');
  });
});
