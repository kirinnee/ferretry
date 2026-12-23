import { expect, test } from 'bun:test';
import { type HoldProcess, holdUntilStopped, startedByLaunchd } from '../../../host/refusal-hold.ts';
import { bootLog } from '../../../host/boot-log.ts';

test('startedByLaunchd: only a set, non-empty label that is not "0" means a launchd job', () => {
  expect(startedByLaunchd({ XPC_SERVICE_NAME: 'com.ferretry.fyd' })).toBe(true);
  expect(startedByLaunchd({ XPC_SERVICE_NAME: '0' })).toBe(false);
  expect(startedByLaunchd({ XPC_SERVICE_NAME: '' })).toBe(false);
  expect(startedByLaunchd({})).toBe(false);
  expect(startedByLaunchd({ INVOCATION_ID: 'abc' })).toBe(false);
});

test('holdUntilStopped stays pending, keeps the loop alive, and resolves its code once the stop is heard', async () => {
  const log: string[] = [];
  const proc: HoldProcess = {
    keepAlive: () => {
      log.push('alive');
      return () => void log.push('released');
    },
  };
  const stop = Promise.withResolvers<void>();
  let settled: number | undefined;
  const held = holdUntilStopped(78, stop.promise, proc).then(code => (settled = code));
  await new Promise(resolve => setImmediate(resolve));
  expect(log).toEqual(['alive']);
  expect(settled).toBeUndefined();
  stop.resolve();
  expect(await held).toBe(78);
  expect(log).toEqual(['alive', 'released']);
});

test('holdUntilStopped after a stop heard while the home was judged ends at once and clears its real timer', async () => {
  expect(await holdUntilStopped(78, Promise.resolve())).toBe(78);
});

test('bootLog drops every line until the home is opened, then writes them', () => {
  const written: string[] = [];
  const log = bootLog(line => void written.push(line));
  log.append('before\n');
  expect(written).toEqual([]);
  log.open();
  log.append('after\n');
  expect(written).toEqual(['after\n']);
});
