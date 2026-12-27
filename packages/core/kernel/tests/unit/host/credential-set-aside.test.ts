import { expect, test } from 'bun:test';
import type { FileIdentity } from '../../../host/adapters/node-fs.ts';
import {
  moveAsideRenewed,
  OneAtATime,
  plainEnough,
  SET_ASIDE_MAX_BYTES,
  agentFolders,
  homeSpellings,
  setAsideName,
  type RenewedFile,
} from '../../../host/credential-set-aside.ts';
import type { ProcessTable } from '../../../host/agent-presence.ts';

const UID = 1000;
const identity = (over: Partial<FileIdentity> = {}): FileIdentity => ({
  kind: 'file',
  device: 1n,
  inode: 5n,
  links: 1,
  size: 600,
  mtimeMs: 1,
  mtimeNs: 1n,
  ctimeNs: 1n,
  mode: 0o600,
  owner: UID,
  group: UID,
  ...over,
});

test('what may be moved aside: a small plain file of our own user; the sign-in exactly 0600, the consent record nobody else may write', () => {
  expect(plainEnough(identity(), UID, 'sign-in')).toBe(true);
  expect(plainEnough(identity({ mode: 0o644 }), UID, 'sign-in')).toBe(false);
  expect(plainEnough(identity({ mode: 0o644 }), UID, 'consent')).toBe(true);
  expect(plainEnough(identity({ mode: 0o664 }), UID, 'consent')).toBe(false);
  expect(plainEnough(identity({ mode: 0o400 }), UID, 'consent')).toBe(false);
  expect(plainEnough(identity({ kind: 'link' }), UID, 'sign-in')).toBe(false);
  expect(plainEnough(identity({ kind: 'directory' }), UID, 'sign-in')).toBe(false);
  expect(plainEnough(identity({ links: 2 }), UID, 'sign-in')).toBe(false);
  expect(plainEnough(identity({ owner: 0 }), UID, 'sign-in')).toBe(false);
  expect(plainEnough(identity({ size: SET_ASIDE_MAX_BYTES + 1 }), UID, 'sign-in')).toBe(false);
  expect(plainEnough(identity({ size: SET_ASIDE_MAX_BYTES }), UID, 'sign-in')).toBe(true);
  expect(plainEnough(identity(), undefined, 'sign-in')).toBe(false);
  expect(setAsideName('token')).toBe('.token.set-aside');
});

test('things for one key go one after another, others are not held up, and a throw does not block the next', async () => {
  const lock = new OneAtATime();
  const order: string[] = [];
  const slow = lock.run('a', async () => {
    await Bun.sleep(30);
    order.push('a1');
  });
  const second = lock.run('a', async () => {
    order.push('a2');
  });
  const other = lock.run('b', async () => {
    order.push('b');
  });
  await Promise.all([slow, second, other]);
  expect(order).toEqual(['b', 'a1', 'a2']);
  await expect(lock.run('a', async () => Promise.reject(new Error('x')))).rejects.toThrow('x');
  expect(await lock.run('a', async () => 'after')).toBe('after');
});

const clearTable: ProcessTable = { pids: async () => [], look: async () => undefined };
function setup(
  over: { fsAt?: Record<string, FileIdentity | undefined>; table?: ProcessTable; kind?: 'sign-in' | 'consent' } = {},
) {
  const there: Record<string, FileIdentity | undefined> = { leaf: identity(), ...over.fsAt };
  const calls: string[] = [];
  const input: RenewedFile = {
    fs: {
      identity: async path => there[path],
      rename: async (from, to) => {
        calls.push(`rename ${from} ${to}`);
        there[to] = there[from];
        there[from] = undefined;
      },
      unlink: async path => {
        calls.push(`unlink ${path}`);
        there[path] = undefined;
      },
    },
    found: identity(),
    leafAt: 'leaf',
    asideAt: 'aside',
    uid: UID,
    kind: over.kind ?? 'sign-in',
    ferretHomes: ['/made/up/home'],
    agentFolders: [],
    table: over.table ?? clearTable,
  };
  return { input, there, calls };
}

test('the move: one rename to the fixed name; the sign-in’s set-aside is kept, the consent record’s is dropped once the link stands', async () => {
  const kept = setup();
  const afterKept = await moveAsideRenewed(kept.input);
  expect(kept.calls).toEqual(['rename leaf aside']);
  await afterKept.finish();
  expect(kept.calls).toEqual(['rename leaf aside']);
  const dropped = setup({ kind: 'consent' });
  const afterDropped = await moveAsideRenewed(dropped.input);
  await afterDropped.finish();
  expect(dropped.calls).toEqual(['rename leaf aside', 'unlink aside']);
});

test('an older plain set-aside is replaced in the same rename; one that is not plain refuses and nothing moves', async () => {
  const replaces = setup({ fsAt: { aside: identity({ inode: 9n }) } });
  await moveAsideRenewed(replaces.input);
  expect(replaces.calls).toEqual(['rename leaf aside']);
  const refuses = setup({ fsAt: { aside: identity({ kind: 'directory' }) } });
  await expect(moveAsideRenewed(refuses.input)).rejects.toMatchObject({ refusal: 'sign_in_not_plain' });
  expect(refuses.calls).toEqual([]);
});

test('not plain, an agent that may run, or no proof: refused, nothing moves', async () => {
  const notPlain = setup();
  await expect(moveAsideRenewed({ ...notPlain.input, found: identity({ links: 2 }) })).rejects.toMatchObject({
    refusal: 'sign_in_not_plain',
  });
  const running = setup({
    table: { pids: async () => [4], look: async () => ({ owner: UID, programs: ['agy'], home: 'inside' }) },
  });
  await expect(moveAsideRenewed(running.input)).rejects.toMatchObject({
    refusal: 'agent_may_run',
    detail: 'agent_running:agy:4',
  });
  const unproved = setup({ table: { pids: async () => Promise.reject(new Error('no')), look: async () => undefined } });
  await expect(moveAsideRenewed(unproved.input)).rejects.toMatchObject({
    refusal: 'agent_may_run',
    detail: 'not_proved',
  });
  expect([...notPlain.calls, ...running.calls, ...unproved.calls]).toEqual([]);
});

test('the file changed between the look and the move, or what was moved is not what was judged: refused as changed', async () => {
  const swapped = setup({ fsAt: { leaf: identity({ inode: 77n }) } });
  await expect(moveAsideRenewed(swapped.input)).rejects.toMatchObject({ refusal: 'changed' });
  const gone = setup({ fsAt: { leaf: undefined } });
  await expect(moveAsideRenewed(gone.input)).rejects.toMatchObject({ refusal: 'changed' });
  const other = setup();
  const original = other.input.fs.rename;
  await expect(
    moveAsideRenewed({
      ...other.input,
      fs: {
        ...other.input.fs,
        rename: async (from, to) => {
          await original(from, to);
          other.there[to] = identity({ inode: 88n });
        },
      },
    }),
  ).rejects.toMatchObject({ refusal: 'changed' });
});

test('the spellings of a home: the name the kernel uses, and its real path when that differs (a home reached over a link)', async () => {
  expect(await homeSpellings({ realpath: async path => path }, '/a/home')).toEqual(['/a/home']);
  expect(await homeSpellings({ realpath: async () => '/real/home' }, '/a/home')).toEqual(['/a/home', '/real/home']);
  expect(await homeSpellings({ realpath: async () => Promise.reject(new Error('gone')) }, '/a/home')).toEqual([
    '/a/home',
  ]);
});

test("the install folders: the agent's folder under the plugin's downloads, once for each spelling of the daemon's home", () => {
  expect(agentFolders(['/h/'], 'state/antigravity/downloads')).toEqual(['/h/state/antigravity/downloads/agy']);
  expect(agentFolders(['/a', '/real/a'], 'state/p/downloads')).toEqual([
    '/a/state/p/downloads/agy',
    '/real/a/state/p/downloads/agy',
  ]);
});
