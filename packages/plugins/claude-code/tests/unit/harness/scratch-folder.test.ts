import { expect, test } from 'bun:test';
import { scratchFolderOf } from '../../../daemon/lib/harness/scratch-folder.ts';

const environment = (folder: unknown, extra: object = {}): string =>
  JSON.stringify({
    type: 'attachment',
    attachment: { type: 'environment', snapshot: { workingDirectory: '/work', scratchpadDirectory: folder } },
    ...extra,
  });

test('the newest environment statement names the folder', () => {
  const text = [
    JSON.stringify({ type: 'user', message: 'hello' }),
    environment('/tmp/claude-1000/s/111111111111/scratchpad'),
    environment('/tmp/claude-1000/s/222222222222/scratchpad'),
    '',
  ].join('\n');
  expect(scratchFolderOf(text)).toBe('/tmp/claude-1000/s/222222222222/scratchpad');
});

test('a line copied from a parent conversation (a fork) names the parent folder and is never taken', () => {
  const text = [
    environment('/tmp/claude-1000/s/111111111111/scratchpad', { forkedFrom: { sessionId: 'parent' } }),
  ].join('\n');
  expect(scratchFolderOf(text)).toBeUndefined();
  expect(
    scratchFolderOf(
      [
        environment('/tmp/claude-1000/s/333333333333/scratchpad'),
        environment('/tmp/claude-1000/s/111111111111/scratchpad', { forkedFrom: {} }),
      ].join('\n'),
    ),
  ).toBe('/tmp/claude-1000/s/333333333333/scratchpad');
});

test('only an environment attachment counts: not another attachment, a user line or a value that is not text', () => {
  expect(
    scratchFolderOf(
      JSON.stringify({
        type: 'user',
        attachment: { type: 'environment', snapshot: { scratchpadDirectory: '/tmp/x' } },
      }),
    ),
  ).toBeUndefined();
  expect(
    scratchFolderOf(
      JSON.stringify({
        type: 'attachment',
        attachment: { type: 'other', snapshot: { scratchpadDirectory: '/tmp/x' } },
      }),
    ),
  ).toBeUndefined();
  expect(scratchFolderOf(environment(42))).toBeUndefined();
  expect(scratchFolderOf(environment(undefined))).toBeUndefined();
});

test('a line cut by the read window, or not JSON, names nothing and stops nothing', () => {
  const whole = environment('/tmp/claude-1000/s/444444444444/scratchpad');
  expect(scratchFolderOf(`${whole.slice(0, 40)}"scratchpadDirectory"\n${whole}\n{"scratchpadDirectory" broken`)).toBe(
    '/tmp/claude-1000/s/444444444444/scratchpad',
  );
  expect(scratchFolderOf('')).toBeUndefined();
});
