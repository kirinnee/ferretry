import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { appendFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * A MOVE BY HAND ONTO THE TERMINAL'S OWN CLAUDE LOGIN (SIT), on a real daemon with the repository's stand-in `claude`, a made-up
 * sign-in and a made-up `~/.claude.json`. Claude Code compares a conversation's owner records with the account it is moved onto;
 * the terminal's login has no account file of Logins' own, so its two ids come from the one door Runtimes opens (`logins.host-account`).
 *
 * It shows: the move goes through and the copied conversation names the terminal's two ids and no other account; `~/.claude.json` and
 * `~/.claude/.credentials.json` are the same bytes with the same stamp after it; the name, email, project and key of the file stand in
 * no file of the machine, no log line and no answer of the daemon; and a broken `~/.claude.json` refuses the move with today's
 * sentence, with none of those words anywhere and the ferret left where it was.
 *
 * NOT shown here: a real Claude Code, the Warden's own move (Kirin's yes to the read is a separate act), a restart or a return after
 * a computer restart (the same ask by Ferrets at every resume).
 */
const WORK = 'claude-work';
const TERMINAL_IDS = {
  accountUuid: 'f1f1f1f1-0000-4000-8000-aaaaaaaaaaaa',
  organizationUuid: 'e2e2e2e2-0000-4000-8000-bbbbbbbbbbbb',
};
const OTHER_IDS = {
  accountUuid: 'a0a0a0a0-0000-4000-8000-cccccccccccc',
  organizationUuid: 'b0b0b0b0-0000-4000-8000-dddddddddddd',
};
/** Words of the made-up file that must stand nowhere else. The ids themselves are allowed in the one copied conversation. */
const MARKERS = ['MARKER-NAME-7731', 'marker-email-7731@example.invalid', '/marker/project/7731', 'MARKER-KEY-7731'];
const BROKEN =
  '{ "oauthAccount": { "displayName": "MARKER-NAME-7731", "emailAddress": marker-email-7731@example.invalid';
/** Today's refusal, in the words of the harness (`parts/account.ts`). */
const REFUSED = 'the account of the login it moves onto could not be read';

let daemon: FreshDaemon;
let accountFile = '';
let credentialsFile = '';
let ferretId = '';
let terminalRuntime = '';
const answers: string[] = [];

const call = async (method: string, route: string, body?: unknown, requestId?: string) => {
  const answer = await daemon.call(method, route, body, requestId);
  answers.push(`${method} ${route} ${String(answer.status)} ${answer.text}`);
  return answer;
};
const ok = async (method: string, route: string, body?: unknown, requestId?: string) => {
  const answer = await call(method, route, body, requestId);
  expect(answer.status, `${method} ${route} ${answer.text}\n${daemon.logs().slice(-3000)}`).toBeLessThan(300);
  return answer.json;
};
const until = async <T>(what: string, read: () => Promise<T | undefined | false>, ms = 90_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const found = await read();
    if (found !== undefined && found !== false) return found;
    if (Date.now() > end) throw new Error(`never happened: ${what}\n${daemon.logs().slice(-3000)}`);
    await Bun.sleep(300);
  }
};
const ferret = async () => await ok('GET', `/v1/ferrets/${ferretId}`);
/** Every file of the machine, with its bytes, but the one made-up account file itself (unless asked for: the counter-proof of the search). */
const files = async function* (withAccountFile = false): AsyncGenerator<readonly [string, Buffer]> {
  for await (const file of new Bun.Glob('**/*').scan({
    cwd: daemon.root,
    dot: true,
    onlyFiles: true,
    followSymlinks: false,
  })) {
    if (!withAccountFile && path.join(daemon.root, file) === accountFile) continue;
    yield [file, await readFile(path.join(daemon.root, file)).catch(() => Buffer.alloc(0))];
  }
};
/** Where any marker stands, in a file of the machine, the daemon's log or an answer: the list of places, empty when nowhere. */
const markersFound = async (withAccountFile = false): Promise<string[]> => {
  const found: string[] = [];
  for await (const [file, bytes] of files(withAccountFile)) {
    const text = bytes.toString('utf8');
    for (const marker of MARKERS) if (text.includes(marker)) found.push(`${marker} in file ${file}`);
  }
  for (const marker of MARKERS) {
    if (daemon.logs().includes(marker)) found.push(`${marker} in the daemon log`);
    for (const answer of answers)
      if (answer.includes(marker)) found.push(`${marker} in an answer: ${answer.slice(0, 120)}`);
  }
  return found;
};
/** The copied conversations: transcripts with `session-owner` records, as their records' accounts. */
const ownersByFile = async (): Promise<Map<string, string[]>> => {
  const found = new Map<string, string[]>();
  for await (const [file, bytes] of files()) {
    if (!file.endsWith('.jsonl') || !file.includes('/projects/')) continue;
    const owners = bytes
      .toString('utf8')
      .split('\n')
      .filter(line => line.includes('"session-owner"'))
      .map(line => {
        try {
          return (JSON.parse(line) as { accountUuid?: string }).accountUuid ?? '';
        } catch {
          return '';
        }
      });
    if (owners.length > 0) found.set(file, owners);
  }
  return found;
};
const stamp = async (file: string) => {
  const info = await stat(file);
  return { size: info.size, mtimeMs: info.mtimeMs, bytes: (await readFile(file)).toString('base64') };
};
const account = (ids: typeof TERMINAL_IDS) =>
  JSON.stringify({
    oauthAccount: {
      ...ids,
      emailAddress: MARKERS[1],
      displayName: MARKERS[0],
      organizationType: 'claude_max',
    },
    projects: { [MARKERS[2] as string]: { allowedTools: [], history: [] } },
    customApiKeyResponses: { approved: [MARKERS[3]] },
  });

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true, backgroundDelaySeconds: 0 });
  accountFile = path.join(daemon.userHome, '.claude.json');
  credentialsFile = path.join(daemon.userHome, '.claude', '.credentials.json');
  await mkdir(path.join(daemon.home, 'config'), { recursive: true });
  await writeFile(path.join(daemon.home, 'config/limits.yaml'), 'enabled: false\n');
  await until('the limits are off', async () => {
    const pending = ((await ok('GET', '/v1/config/status')).pending ?? []) as { path: string; etag: string }[];
    const held = pending.filter(item => item.path.startsWith('limits'));
    for (const item of held) await ok('POST', '/v1/config/confirm', { path: item.path, etag: item.etag });
    return held.length > 0;
  });
  const applied = async (change: unknown) => {
    const staged = await ok('POST', '/v1/runtimes/proposals', { change });
    await ok('POST', `/v1/runtimes/proposals/${staged.id as string}/apply`, {});
  };
  // The terminal's own login and its runtime: the host's setup, imported before the made-up account file exists.
  await applied({ kind: 'setup.import', include: ['claude-code'] });
  // A second login that Ferretry keeps, with a runtime of its own: where the ferret starts.
  const added = await ok('POST', '/v1/logins/changes', { kind: 'login.add', id: WORK, harness: 'claude-code' });
  await ok('POST', `/v1/logins/changes/${added.id as string}/apply`, {});
  const signIn = await ok('POST', '/v1/logins/sign-in', { loginId: WORK });
  const flow = `/v1/logins/sign-in/${signIn.flowId as string}`;
  await until('the sign-in page', async () => ((await ok('GET', flow)).state === 'awaiting-code' ? true : undefined));
  await ok('POST', flow, { code: 'first-code#first-state' });
  await until('the sign-in', async () => ((await ok('GET', flow)).state === 'complete' ? true : undefined), 30_000);
  await applied({
    kind: 'runtime.put',
    name: 'work',
    credential: WORK,
    profile: 'claude-starter',
    create: true,
    addAnother: true,
  });
  const runtimes = (
    (await ok('GET', '/v1/runtimes')).runtimes as { name: string; credential: { id: string } }[]
  ).filter(runtime => runtime.credential.id !== WORK);
  expect(
    runtimes.map(runtime => runtime.name),
    'the terminal login has a runtime',
  ).not.toHaveLength(0);
  terminalRuntime = (runtimes[0] as { name: string }).name;

  // A ferret on the Ferretry-kept login, one turn old.
  const made = await ok('POST', '/v1/ferrets', {
    folder: daemon.project,
    harness: 'claude-code',
    mode: 'interactive',
    runtime: 'work',
  });
  ferretId = made.id as string;
  await until('the ferret is ready', async () => (await ferret()).state === 'idle');
  await ok(
    'POST',
    `/v1/ferrets/${ferretId}/send`,
    { message: 'hello before the move', sendId: 'before-move' },
    'before-move',
  );
  const transcript = await until('the first turn is written', async () => {
    for await (const [file, bytes] of files())
      if (file.endsWith('.jsonl') && file.includes('/projects/') && bytes.includes('FAKE-REPLY')) return file;
    return undefined;
  });
  // The stand-in writes no owner record (the real Claude Code does): the conversation belongs to ANOTHER account.
  await appendFile(
    path.join(daemon.root, transcript),
    `${JSON.stringify({ type: 'session-owner', ...OTHER_IDS, sessionId: 'seed' })}\n`,
  );
  // The made-up terminal account file, written after the setup import so nothing else reads it on the way.
  await writeFile(accountFile, BROKEN);
});

afterAll(async () => {
  await daemon?.stop();
});

describe('a move by hand onto the terminal’s own Claude login (SIT)', () => {
  it('should refuse a broken account file with today’s sentence, leave the ferret where it was, and leave no word of the file anywhere', async () => {
    const before = { account: await stamp(accountFile), credentials: await stamp(credentialsFile) };

    const refused = await call('POST', `/v1/ferrets/${ferretId}/move`, { agent: terminalRuntime }, 'move-broken');

    expect(refused.status, refused.text).toBeGreaterThanOrEqual(400);
    expect(refused.text).toContain(REFUSED);
    expect((await ferret()).runtime ?? 'work').toBe('work');
    expect(await stamp(accountFile)).toEqual(before.account);
    expect(await stamp(credentialsFile)).toEqual(before.credentials);
    expect(await markersFound()).toEqual([]);
  });

  it('should move the ferret onto the terminal’s login: the copy names its two ids and no other account, both files stay byte for byte, and no word of the file stands anywhere', async () => {
    await writeFile(accountFile, account(TERMINAL_IDS));
    const before = { account: await stamp(accountFile), credentials: await stamp(credentialsFile) };

    const moved = await ok('POST', `/v1/ferrets/${ferretId}/move`, { agent: terminalRuntime }, 'move-by-hand');

    expect(JSON.stringify(moved)).not.toContain(TERMINAL_IDS.accountUuid);
    await until('the ferret is back and on the terminal’s login', async () => {
      const now = await ferret();
      return now.state === 'idle' && now.runtime === terminalRuntime ? now : undefined;
    });
    // The copied conversation: every owner record of ONE file names the terminal's account, and nothing names the other one.
    const owners = await ownersByFile();
    const copies = [...owners.entries()].filter(([, accounts]) =>
      accounts.every(id => id === TERMINAL_IDS.accountUuid),
    );
    expect(copies.length, JSON.stringify([...owners.entries()])).toBeGreaterThan(0);
    // Both files of the terminal are the same bytes with the same stamp.
    expect(await stamp(accountFile)).toEqual(before.account);
    expect(await stamp(credentialsFile)).toEqual(before.credentials);
    // The name, email, project and key of the file stand nowhere else.
    expect(await markersFound()).toEqual([]);
  });

  it('should hold the same after a restart of the CLI: the ids are asked again, the copy still names the terminal’s account, both files stay, and no word of the file stands anywhere', async () => {
    const before = {
      account: await stamp(accountFile),
      credentials: await stamp(credentialsFile),
      launches: (await ferret()).launchCount ?? 0,
    };

    const restarted = await ok(
      'POST',
      '/v1/restarts',
      { scope: 'ids', ids: [ferretId], when: 'now' },
      'restart-on-terminal-login',
    );

    expect(restarted, JSON.stringify(restarted)).toMatchObject({
      restarted: [{ id: ferretId }],
      queued: [],
      failed: [],
    });
    await until('the ferret is back on the terminal’s login after the restart', async () => {
      const now = await ferret();
      return now.state === 'idle' && now.runtime === terminalRuntime && (now.launchCount ?? 0) > before.launches
        ? now
        : undefined;
    });
    const owners = await ownersByFile();
    for (const [file, accounts] of owners)
      if (accounts.includes(TERMINAL_IDS.accountUuid))
        expect(
          accounts.every(id => id === TERMINAL_IDS.accountUuid),
          `a copy names two accounts: ${file}`,
        ).toBe(true);
    expect(await stamp(accountFile)).toEqual(before.account);
    expect(await stamp(credentialsFile)).toEqual(before.credentials);
    expect(await markersFound()).toEqual([]);
  });

  it('should find all four markers when the account file itself is in the search: an empty list can not come from a search that sees nothing', async () => {
    const found = await markersFound(true);

    for (const marker of MARKERS)
      expect(
        found.some(place => place.startsWith(marker)),
        `not found: ${marker}`,
      ).toBe(true);
  });
});
