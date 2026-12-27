import { expect, test } from 'bun:test';
import { answerSendId } from '../../../../app/lib/answer-send-id.ts';

test('the page works out the written-down id: A12, round 2 (three rounds are held) is an_49ad09a06adfc548f00ca6ea', async () => {
  // made by `printf 'agenda\0A12\0%s' 2 | sha256sum | cut -c1-24`: the same on the daemon's side, so a change of the rule turns this red
  expect(await answerSendId('A12', 3)).toBe('deliver:an_49ad09a06adfc548f00ca6ea');
});

test('no SHA-256 on this page (plain http), none that works, or no round: no id, so the card comes as it always did', async () => {
  expect(await answerSendId('A12', 3, undefined)).toBeUndefined();
  expect(
    await answerSendId('A12', 3, {
      digest: async () => {
        throw new Error('not allowed here');
      },
    }),
  ).toBeUndefined();
  expect(await answerSendId('A12', 0)).toBeUndefined();
  expect(await answerSendId('A12', 1.5)).toBeUndefined();
});

test('it never makes a press wait: an answer of the hash that comes later is still just a promise the caller may ignore', async () => {
  let release: (() => void) | undefined;
  const slow = {
    digest: async (): Promise<ArrayBuffer> => {
      await new Promise<void>(resolve => (release = resolve));
      return new Uint8Array(32).buffer;
    },
  };
  const pending = answerSendId('A1', 1, slow);
  let settled = false;
  void pending.then(() => (settled = true));
  await Promise.resolve();
  expect(settled).toBe(false);
  release?.();
  expect(await pending).toMatch(/^deliver:an_0{24}$/u);
});
