import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { age } from '../support/each-message-rows.ts';
import {
  type AgyRig,
  heldAgents,
  inChat,
  say,
  startAgyRig,
  startFerret,
  stateOf,
  waitFor,
} from '../support/stand-in-agy.ts';

setDefaultTimeout(400_000);

/**
 * WHAT STAYS AND WHAT GOES WHEN A FERRET IS DELETED (SIT). A real `fyd` on an empty home, three ferrets of the Antigravity harness on a
 * stand-in `agy`: one is deleted, one is only stopped, one goes on. The daemon is killed right after the deletion, before Terminals has
 * looked, so the next start has to do it. Made-up words; loopback only.
 */
let rig: AgyRig;
beforeAll(async () => {
  rig = await startAgyRig({ backgroundDelaySeconds: 0 });
});
afterAll(async () => {
  await rig?.stop();
});

const at = (...parts: string[]): string => path.join(rig.daemon.home, 'state', ...parts);
const there = async (file: string): Promise<boolean> =>
  await lstat(file).then(
    () => true,
    () => false,
  );
/** Every file below a folder with what it holds (a pipe or a link by its name alone). */
async function whole(folder: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (!entry.isDirectory())
      found[path.relative(folder, file)] = entry.isFile() ? await readFile(file, 'utf8') : 'not a file';
  }
  return found;
}

it('the closed lines go, the agent’s home stays, and nothing of another ferret is touched', async () => {
  const start = async (word: string): Promise<string> => {
    await rig.script([[say(word), { end: 'end_turn' }]]);
    const id = await startFerret(rig, `Say ${word}.`);
    await waitFor(
      rig,
      `${word} is in the chat`,
      () => inChat(rig, word),
      count => count >= 1,
    );
    await waitFor(
      rig,
      `${word} is idle`,
      () => stateOf(rig, id),
      state => state === 'idle',
    );
    return id;
  };
  const deleted = await start('WORD-DELETED');
  const stopped = await start('WORD-STOPPED');
  const live = await start('WORD-LIVE');
  for (const id of [deleted, stopped]) {
    await rig.daemon.call('POST', `/v1/ferrets/${id}/stop`, {});
    await waitFor(
      rig,
      'it is stopped',
      () => stateOf(rig, id),
      state => state === 'stopped',
    );
  }
  const lines = (id: string): string => at('terminals/held-pipes', id);
  const home = (id: string): string => at('antigravity/agent-homes', id);
  const signIn = path.join(rig.daemon.userHome, '.gemini/antigravity-cli/antigravity-oauth-token-unified');
  const before = {
    home: await whole(home(deleted)),
    stopped: await whole(lines(stopped)),
    signIn: await readFile(signIn, 'utf8'),
  };
  const names = (files: Record<string, string>) => Object.keys(files).map(file => path.basename(file));
  expect(names(await whole(lines(deleted)))).toContain('out.jsonl');
  expect(names(before.stopped)).toContain('out.jsonl');
  expect(Object.keys(before.home).length).toBeGreaterThan(2);

  await rig.daemon.restart(async () => await age(rig.daemon, deleted));
  await waitFor(
    rig,
    'it is due',
    async () => (await rig.daemon.call('GET', '/v1/retention/due?kind=ferret')).text,
    text => text.includes(deleted) && !text.includes(stopped),
    240_000,
  );
  // The housekeeping job may be at work in the same moment: then the purge is asked for again.
  await waitFor(
    rig,
    'it is deleted',
    async () => {
      await rig.daemon.call('POST', '/v1/retention/purge', { kind: 'ferret' });
      return (await rig.daemon.call('GET', `/v1/ferrets/${deleted}`)).status;
    },
    status => status === 410,
  );
  // The deletion itself takes nothing of Terminals: the daemon dies here, and the next start does it.
  expect(await there(lines(deleted))).toBe(true);
  await rig.daemon.restart(undefined, { signal: 'SIGKILL' });
  await waitFor(
    rig,
    'the closed lines are gone',
    () => there(lines(deleted)),
    found => !found,
  );

  expect(await whole(home(deleted))).toEqual(before.home);
  expect(await inChat(rig, 'WORD-DELETED')).toBeGreaterThanOrEqual(1);
  expect(await readFile(signIn, 'utf8')).toBe(before.signIn);
  expect(await whole(lines(stopped))).toEqual(before.stopped);
  expect(await there(lines(live))).toBe(true);
  expect(await heldAgents(rig)).toBe(1);
  expect(await stateOf(rig, live)).toBe('idle');
  expect(await stateOf(rig, stopped)).toBe('stopped');
  expect(await readFile(at('terminals/terminals.json'), 'utf8')).not.toContain(deleted);
});
