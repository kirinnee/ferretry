import { expect, test } from 'bun:test';
import type { HostFactsPort } from '@ferretry/kernel/contract';
import { scratchInUse } from '../../../../daemon/adapters/scratch/scratch-use.ts';

const FOLDER = '/tmp/claude-1000/s/123456789012';
const errno = (code: string) => Object.assign(new Error(code), { code });
interface Proc {
  readonly cwd?: string | undefined;
  readonly fds?: Record<string, string> | Error;
  readonly status?: string | Error;
}
const status = (uid: number) => `Name:\tx\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`;

type Looks = Pick<HostFactsPort, 'platform' | 'pids' | 'procFile' | 'procWorkingDirectory' | 'procFds' | 'procFdLink'>;
const facts = (procs: Record<number, Proc>, platform = 'linux', own = status(1000)): HostFactsPort => {
  const looks: Looks = {
    platform,
    pids: async () => Object.keys(procs).map(Number),
    procFile: async (pid, file) => {
      if (pid === 'self') return own;
      const found = procs[pid]?.status;
      if (found instanceof Error) throw found;
      if (found === undefined || file !== 'status') throw errno('ENOENT');
      return found;
    },
    procWorkingDirectory: async pid => procs[pid]?.cwd,
    procFds: async pid => {
      const fds = procs[pid]?.fds;
      if (fds instanceof Error) throw fds;
      return Object.keys(fds ?? {});
    },
    procFdLink: async (pid, fd) => {
      const found = (procs[pid]?.fds as Record<string, string> | undefined)?.[fd];
      if (found === undefined) throw errno('ENOENT');
      return found;
    },
  };
  return looks as unknown as HostFactsPort;
};

test('nothing holds it: not in use', async () => {
  expect(
    await scratchInUse(
      facts({ 1: { cwd: '/home/me', fds: { '0': '/dev/null', '3': '/tmp/claude-1000/s/123456789013/x' } } }),
      FOLDER,
    ),
  ).toBe(false);
});

test('a process working in it, or in a folder below it, holds it', async () => {
  expect(await scratchInUse(facts({ 1: { cwd: FOLDER, fds: {} } }), FOLDER)).toBe(true);
  expect(await scratchInUse(facts({ 1: { cwd: `${FOLDER}/scratchpad/deep`, fds: {} } }), FOLDER)).toBe(true);
});

test('a file open under it holds it, a deleted one too, and a sibling with the same prefix does not', async () => {
  expect(await scratchInUse(facts({ 1: { fds: { '5': `${FOLDER}/scratchpad/out.log` } } }), FOLDER)).toBe(true);
  expect(await scratchInUse(facts({ 1: { fds: { '5': `${FOLDER}/scratchpad/out.log (deleted)` } } }), FOLDER)).toBe(
    true,
  );
  expect(await scratchInUse(facts({ 1: { fds: { '5': `${FOLDER}0/out.log` } } }), FOLDER)).toBe(false);
});

test('a process that ended while it was looked at has no opinion; a descriptor closed meanwhile too', async () => {
  expect(
    await scratchInUse(
      facts({
        1: { fds: errno('ENOENT') },
        2: { fds: errno('ESRCH') },
        3: { fds: errno('EACCES'), status: errno('ENOENT') },
      }),
      FOLDER,
    ),
  ).toBe(false);
  const closing = facts({ 1: { fds: { '5': 'x' } } });
  (closing as unknown as { procFdLink: () => Promise<string> }).procFdLink = async () => {
    throw errno('ENOENT');
  };
  expect(await scratchInUse(closing, FOLDER)).toBe(false);
});

test("another user's unreadable process is not ours to wait for", async () => {
  expect(await scratchInUse(facts({ 1: { fds: errno('EACCES'), status: status(0) } }), FOLDER)).toBe(false);
});

test('our own process that cannot be read means it cannot be told', async () => {
  expect(await scratchInUse(facts({ 1: { fds: errno('EACCES'), status: status(1000) } }), FOLDER)).toBeUndefined();
  expect(await scratchInUse(facts({ 1: { fds: errno('EACCES'), status: errno('EACCES') } }), FOLDER)).toBeUndefined();
  expect(
    await scratchInUse(facts({ 1: { fds: errno('EACCES'), status: 'garbage without a uid' } }), FOLDER),
  ).toBeUndefined();
});

test('a host that cannot look at all, or that fails while looking, cannot tell', async () => {
  expect(await scratchInUse(facts({}, 'darwin'), FOLDER)).toBeUndefined();
  expect(await scratchInUse(facts({}, 'linux', 'no uid line here'), FOLDER)).toBeUndefined();
  const broken = facts({});
  (broken as unknown as { pids: () => Promise<number[]> }).pids = async () => {
    throw new Error('procfs gone');
  };
  expect(await scratchInUse(broken, FOLDER)).toBeUndefined();
});
