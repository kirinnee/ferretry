/**
 * THE FIRST FRAME OF A SEND THAT CARRIES A PICTURE. The composer uploads a file the moment it is picked, so the send holds
 * only its id; the bubble can draw the picture from that first frame only if the outbox also keeps what the file is called and
 * its type. This must reach the outbox entry (and its view) from the composer's `startSend`.
 */
import { describe, expect, test } from 'bun:test';
import { startSend } from '../../../../app/composer/instant-send.ts';
import { MemoryOutboxBackend, type OutboxSender, SendOutbox } from '../../../../app/composer/send-outbox.ts';
import { joinOutbox } from '../../../../app/queue/send-queue.ts';

const never: OutboxSender = { send: () => new Promise(() => undefined), upload: async () => 'att' };
const outbox = () => {
  let n = 0;
  return new SendOutbox({
    backend: new MemoryOutboxBackend(),
    mintId: () => `m${++n}`,
    resolve: async () => never,
    setTimer: () => 0,
    clearTimer: () => undefined,
  });
};

describe('a send that carries an uploaded picture', () => {
  test('keeps its name and type beside its id, from the composer to the bubble', () => {
    const held = outbox();
    const uploaded = [{ id: 'att_1', name: 'onboarding.png', type: 'image/png' }];
    startSend(
      { outbox: held, api: undefined, daemonId: 'd1', ferretId: 's1' },
      {
        message: 'The Continue button is hidden',
        attachmentIds: ['att_1'],
        uploaded,
        files: [],
        interrupt: false,
        references: [],
        clear: undefined,
      },
    );
    const [entry] = held.snapshot();
    expect(entry?.attachmentIds).toEqual(['att_1']);
    expect(entry?.uploaded).toEqual(uploaded);
    const [record] = joinOutbox([], held.snapshot(), new Set());
    expect(record?.outbox?.uploaded).toEqual([{ id: 'att_1', filename: 'onboarding.png', mime: 'image/png' }]);
  });
});
