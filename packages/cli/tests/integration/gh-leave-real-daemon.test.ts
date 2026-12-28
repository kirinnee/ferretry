import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { REPO } from './support/merge-names.ts';
import { checkoutOf, connectedProject, LEAD } from './support/merge-world.ts';
import { type PairedDevice, pairedDevice } from './support/paired-device.ts';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * "FOR 1 HOUR" ON A GITHUB QUESTION, on a real daemon with every real plugin: pressed as the app does it, by a paired device over its sealed session. Asks
 * keeps the answer, Access says which devices are paired, and the settings file is watched for real. GitHub and `gh` are stand-ins (the preload): a
 * command that is let through ends with code 0, or, where the machine has no `gh`, with the sentence of the send itself that there is none.
 */

setDefaultTimeout(180_000);

let daemon: RealDaemon;
let app: PairedDevice;
beforeAll(async () => {
  app = await pairedDevice();
  daemon = await bootRealDaemon([LEAD], app.seed, {
    preload: join(import.meta.dir, 'support/stand-in-github-preload.ts'),
    workOn: true,
  });
  // A device that opens without its passkey: what a passkey guards is Gate's own test.
  expect((await daemon.call('PATCH', '/v1/security', { unlockOnOpen: false })).status).toBe(200);
  await connectedProject(daemon);
});
afterAll(async () => await daemon?.dispose());

const AGENDA = `/v1/ferrets/${LEAD.id}/agenda`;
const read = async <T>(path: string): Promise<T> => JSON.parse((await daemon.call('GET', path)).text) as T;

/** The owner sets the row and confirms it where it has to be confirmed. */
const row = async (setting: 'ask' | 'off'): Promise<void> => {
  const path = 'git-accounts.yaml';
  const file = async () => await read<{ etag?: string; state?: string }>(`/v1/config/file?path=${path}`);
  const text = `acts:\n  work: ${setting}\n`;
  const { etag } = await file();
  const put = await daemon.call('PUT', '/v1/config/file', { path, text, ...(etag === undefined ? {} : { etag }) });
  expect(put.status, put.text).toBeLessThan(300);
  const now = await file();
  if (now.state !== 'pending') return;
  const confirmed = await daemon.call('POST', '/v1/config/confirm', { path, etag: now.etag });
  expect(confirmed.status, confirmed.text).toBe(200);
};

const write = async (title: string): Promise<{ refused?: string; exitCode?: number }> => {
  const argv = ['issue', 'create', '--title', title, '--body', 'Under the old tree.'];
  const headers = { authorization: `Bearer ${daemon.tokenOf(LEAD.id)}`, 'x-fy-request-id': crypto.randomUUID() };
  const answer = await daemon.call('POST', '/v1/git-accounts/gh/run', { argv, cwd: checkoutOf(daemon) }, headers);
  expect(answer.status, answer.text).toBe(200);
  return JSON.parse(answer.text) as { refused?: string; exitCode?: number };
};
/** Whether it got as far as `gh`. */
const sent = ({ refused, exitCode }: { refused?: string; exitCode?: number }): boolean =>
  exitCode === 0 || refused?.startsWith("Ferretry's gh cannot run: no gh program") === true;
const open = async (): Promise<string[]> => {
  const { items } = await read<{ items: { id: string }[] }>(AGENDA);
  return items.filter(item => JSON.stringify(item).includes('wants to write an issue')).map(item => item.id);
};
/** Runs a command that must be asked for: its question, and the call that waits for the answer. */
const asked = async (title: string): Promise<{ id: string; running: ReturnType<typeof write> }> => {
  const before = await open();
  const running = write(title);
  // One nobody answers is cut off with the daemon at the end.
  running.catch(() => undefined);
  let fresh: string[] = [];
  for (const until = Date.now() + 15_000; fresh.length === 0 && Date.now() < until; await Bun.sleep(100))
    fresh = (await open()).filter(id => !before.includes(id));
  expect(fresh).toHaveLength(1);
  return { id: fresh[0] ?? '', running };
};
/** The same, and `For 1 hour` pressed on it as the app does. */
const allowedForAnHour = async (title: string): Promise<string> => {
  const { id, running } = await asked(title);
  const response = { kind: 'multiple-choice', choice: 'For 1 hour' };
  const press = await app.call(daemon, 'POST', AGENDA, { action: 'resolve', id, response, askVersion: 1 });
  expect(press.status, press.text).toBe(200);
  const first = await running;
  // A call that had stopped waiting is run again, as its sentence says.
  const answer = first.refused?.includes('Still waiting') === true ? await write(title) : first;
  expect(sent(answer), answer.refused).toBe(true);
  return id;
};
/** What stands allowed, as the app reads it, or after its press on "Take back". */
const allowed = async (takeBack?: string): Promise<string[]> => {
  const path = '/v1/git-accounts/gh-leaves';
  const answer =
    takeBack === undefined
      ? await app.call(daemon, 'GET', path)
      : await app.call(daemon, 'DELETE', `${path}/${takeBack}`);
  expect(answer.status, answer.text).toBe(200);
  return (JSON.parse(answer.text) as { leaves: { ask: string }[] }).leaves.map(({ ask }) => ask);
};
const log = async () => {
  type Line = { event: string; actor: object; detail?: Record<string, unknown> };
  const { records } = await read<{ records: Line[] }>('/v1/audit?limit=200');
  return records.filter(({ event }) => event.startsWith('git-account.gh.leave'));
};

describe('a yes that lasts', () => {
  it('lets the next command through; Take back, a row turned off and on again, and a removed device end it', async () => {
    await row('ask');
    const first = await allowedForAnHour('Count the apples');
    expect(sent(await write('Count the pears'))).toBe(true);
    expect(await allowed()).toEqual([first]);
    expect(await log()).toMatchObject([
      {
        event: 'git-account.gh.leave-given',
        actor: { kind: 'device' },
        detail: { ferret: LEAD.id, row: 'work', repo: REPO, consentRef: first, choice: 'For 1 hour' },
      },
    ]);

    expect(await allowed(first)).toEqual([]);
    const second = await allowedForAnHour('Count the cherries');
    expect(await allowed()).toEqual([second]);

    await row('off');
    expect((await write('Count the plums')).refused).toContain('Pull requests, issues and CI');
    await row('ask');
    const third = await allowedForAnHour('Count the plums');
    expect(new Set([first, second, third]).size).toBe(3);
    expect(sent(await write('Count the nuts'))).toBe(true);

    const { devices } = await read<{ devices: { id: string }[] }>('/v1/pair/devices');
    expect(devices).toHaveLength(1);
    const removed = await daemon.call('DELETE', `/v1/pair/devices/${String(devices[0]?.id)}`);
    expect(removed.status, removed.text).toBeLessThan(300);
    await asked('Count the seeds');
  });
});
