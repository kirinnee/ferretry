/**
 * A FERRET'S CHANGE OF WHAT FERRETS RUN WITH WAITS FOR THE OWNER, on the real daemon and by every way a ferret has: its own
 * tool (`POST /v1/agent/config`, what `config_write` calls) and the file on the disk; the route `fy config write` uses refuses
 * a ferret. The owner's own change does not wait. That a new ferret gets the version before in the meantime is proved with a
 * started harness in Ferrets' `ferret-auth.test.ts`. Made-up commands that nothing runs: no harness is started here.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from '../support/real-daemon.ts';

const SETTINGS = 'claude-code/settings/base.yaml';
const FIRST = 'settings:\n  model: opus\n';
const SWITCH_ON = 'enabled: true\nagentControl:\n  ferretrySettings: true\n';
const PROFILE = 'contents:\n  - settings/base\n  - settings/guard\n';
const withStatusLine = (command: string): string =>
  `${FIRST}  statusLine:\n    type: command\n    command: ${command}\n`;

let daemon: RealDaemon;

beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }], {
    'config/limits.yaml': SWITCH_ON,
    'config/logins/work.yaml': 'harness: claude-code\nstore: ferretry\n',
    'config/runtimes/main.yaml': 'login: work\nprofile: main\n',
    'config/profiles/main.yaml': PROFILE,
    'config/claude-code/settings/guard.yaml': 'settings:\n  permissions:\n    deny:\n      - Bash(rm:*)\n',
    [`config/${SETTINGS}`]: FIRST,
  });
}, 120_000);

afterAll(async () => {
  await daemon?.dispose();
}, 30_000);

interface Status {
  readonly pending: readonly { readonly path: string; readonly etag: string; readonly changes: readonly string[] }[];
}
const waiting = async (): Promise<Status['pending']> =>
  (JSON.parse((await daemon.call('GET', '/v1/config/status')).text) as Status).pending;

/** The one waiting change, then dropped by the owner, so the next way starts from the same machine. */
async function takeWaiting(path: string): Promise<string> {
  const held = await waiting();
  expect(held.map(row => row.path)).toEqual([path]);
  const etag = held[0]?.etag;
  expect((await daemon.call('POST', '/v1/config/discard', { path, etag })).status).toBe(200);
  expect(await waiting()).toEqual([]);
  return held[0]?.changes.join(' ') ?? '';
}

/** One call of the ferret's own configuration tool, with its own credential. */
async function byTool(path: string, text: string): Promise<void> {
  const answer = await daemon.call(
    'POST',
    '/v1/agent/config',
    { tool: 'config.write', path, text },
    { authorization: `Bearer ${daemon.tokenOf('f1')}` },
  );
  expect(answer.status, answer.text).toBe(200);
}

describe('a ferret’s change waits', () => {
  test('nothing waits before it', async () => {
    expect(await waiting()).toEqual([]);
  });

  /** What the ferret writes with its own tool, and the words the owner must find in what waits. */
  const ROWS: readonly (readonly [what: string, path: string, text: string, said: string])[] = [
    ['a status line', SETTINGS, withStatusLine('./made-up.sh'), '“statusLine.command=./made-up.sh”'],
    [
      'a hook in a settings file',
      SETTINGS,
      `${FIRST}  hooks:\n    Stop:\n      - hooks:\n          - type: command\n            command: ./made-up.sh\n`,
      './made-up.sh',
    ],
    ['a name in env', SETTINGS, `${FIRST}  env:\n    PKG: made-up-package\n`, '“env.PKG=made-up-package”'],
    [
      'an address in env',
      SETTINGS,
      `${FIRST}  env:\n    BASE_URL: https://made-up.example/x\n`,
      '“env.BASE_URL=https://made-up.example/x”',
    ],
    ['a key nobody here knows', SETTINGS, `${FIRST}  aKeyOfTomorrow: made-up\n`, '“aKeyOfTomorrow=made-up”'],
    ['a launch flag', SETTINGS, `${FIRST}flags:\n  - --plugin-dir=/made/up\n`, '--plugin-dir=/made/up'],
    ['a rule taken out', 'claude-code/settings/guard.yaml', 'settings: {}\n', 'Bash(rm:*)'],
    ['a command of Codex', 'codex/settings/base.yaml', 'settings:\n  notify:\n    - ./made-up.sh\n', './made-up.sh'],
    ['a layer pulled in', 'profiles/main.yaml', `${PROFILE}  - hooks/made-up\n`, 'hooks/made-up'],
    ['a layer taken out', 'profiles/main.yaml', 'contents:\n  - settings/base\n', 'takes “settings/guard” out'],
    ['another profile of a runtime', 'runtimes/main.yaml', 'login: work\nprofile: other\n', 'profile=other'],
  ];
  for (const [what, path, text, said] of ROWS)
    test(`its own tool: ${what}`, async () => {
      await byTool(path, text);
      expect(await takeWaiting(path)).toContain(said);
    }, 30_000);

  /** The disk asks no switch: a ferret's shell can write the file whether the owner lets ferrets change settings or not. */
  for (const allowed of [true, false])
    test(`the file on the disk, written as a ferret’s shell would, with the owner’s switch ${allowed ? 'on' : 'off'}`, async () => {
      const switched = await daemon.call('PUT', '/v1/config/file', {
        path: 'limits.yaml',
        text: `enabled: true\nagentControl:\n  ferretrySettings: ${String(allowed)}\n`,
      });
      expect(JSON.parse(switched.text)).toMatchObject({ outcome: 'applied' });
      try {
        const tool = await daemon.call(
          'POST',
          '/v1/agent/config',
          { tool: 'config.read', path: SETTINGS },
          { authorization: `Bearer ${daemon.tokenOf('f1')}` },
        );
        expect(tool.status === 200, tool.text).toBe(allowed);
        // Another command in each row, so that neither finds the text of the other in effect.
        const command = `./from-disk-${String(allowed)}.sh`;
        await writeFile(join(daemon.home, 'config', SETTINGS), withStatusLine(command));
        const until = Date.now() + 15_000;
        while ((await waiting()).length === 0 && Date.now() < until) await Bun.sleep(100);
        expect(await takeWaiting(SETTINGS)).toContain(command);
      } finally {
        await daemon.call('PUT', '/v1/config/file', { path: 'limits.yaml', text: SWITCH_ON });
      }
    }, 60_000);

  test('the route of `fy config write` refuses a ferret, and nothing changes', async () => {
    const read = async () => (await daemon.call('GET', `/v1/config/file?path=${encodeURIComponent(SETTINGS)}`)).text;
    const before = await read();
    const answer = await daemon.call(
      'PUT',
      '/v1/config/file',
      { path: SETTINGS, text: withStatusLine('./made-up.sh') },
      { authorization: `Bearer ${daemon.tokenOf('f1')}` },
    );
    expect(answer.status, answer.text).toBe(403);
    expect(await read()).toBe(before);
    expect(await waiting()).toEqual([]);
  });

  test('a model name does not wait', async () => {
    await byTool(SETTINGS, 'settings:\n  model: sonnet\n');
    expect(await waiting()).toEqual([]);
  });
});

describe('the owner', () => {
  test('cannot allow a change that is too long to be shown whole', async () => {
    await byTool(SETTINGS, withStatusLine(`./made-up.sh ${'a'.repeat(2100)}`));
    const etag = (await waiting())[0]?.etag;
    const answer = await daemon.call('POST', '/v1/config/confirm', { path: SETTINGS, etag });
    expect(JSON.parse(answer.text)).toMatchObject({ path: SETTINGS, confirmed: false });
    await takeWaiting(SETTINGS);
  }, 60_000);

  test('allows a waiting change, and then it is in effect', async () => {
    await byTool(SETTINGS, withStatusLine('./made-up.sh'));
    const etag = (await waiting())[0]?.etag;
    const answer = await daemon.call('POST', '/v1/config/confirm', { path: SETTINGS, etag });
    expect(JSON.parse(answer.text)).toEqual({ path: SETTINGS, confirmed: true });
    expect(await waiting()).toEqual([]);
  }, 60_000);

  test('changes the same file without waiting', async () => {
    const path = encodeURIComponent(SETTINGS);
    const { etag } = JSON.parse((await daemon.call('GET', `/v1/config/file?path=${path}`)).text) as { etag: string };
    const put = await daemon.call('PUT', '/v1/config/file', {
      path: SETTINGS,
      text: withStatusLine('./of-the-owner.sh'),
      etag,
    });
    expect(put.status, put.text).toBe(200);
    expect(await waiting()).toEqual([]);
  });
});
