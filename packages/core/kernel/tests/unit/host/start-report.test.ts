import { expect, test } from 'bun:test';
import { reportStart } from '../../../host/start-report.ts';

const identity = { fingerprint: 'abcdefghijklmnop' };
const said = async (doctor: () => Promise<readonly { state: string; detail: string }[]>): Promise<string[]> => {
  const lines: string[] = [];
  await reportStart({ identity, doctor }, '5.0.0', line => void lines.push(line));
  return lines;
};

test('says each failed start check, then that the daemon is ready', async () => {
  const lines = await said(async () => [
    { state: 'ok', detail: 'fine' },
    { state: 'fail', detail: 'no tmux' },
  ]);
  expect(lines).toEqual(['fyd: no tmux\n', 'fyd 5.0.0 ready (abcdefghijkl)\n']);
});

test('start checks that throw (a stop closed what they read) are one line, never an end of the process', async () => {
  const ready = 'fyd 5.0.0 ready (abcdefghijkl)\n';
  expect(await said(() => Promise.reject(new Error('closed')))).toEqual([
    'fyd: the start checks did not finish: closed\n',
    ready,
  ]);
  expect(await said(() => Promise.reject('boom'))).toEqual([
    'fyd: the start checks did not finish: unknown error\n',
    ready,
  ]);
});
