import { describe, expect, it } from 'bun:test';
import { parseSessionId } from '../../../contract/index.ts';
import { buildSendHalf, type SendHalfDeps } from '../../../daemon/send-half.ts';

const ID = parseSessionId('session-1');
const LAMP = `att_${'a'.repeat(64)}`;
const GATE = `att_${'b'.repeat(64)}`;
const VIDEO = `att_${'c'.repeat(64)}`;

/**
 * The REAL send half over a store that knows LAMP once, under its FIRST name (`picture-3-lamp.jpg`), and a harness that writes the files it
 * is given where an agent finds them: what the ferret is handed is read off those writes. A large file lies once where it was put.
 */
function world() {
  const written: { name: string; folder: string }[] = [];
  const stored: Record<string, { filename: string; mime: string; large?: boolean }> = {
    [LAMP]: { filename: 'picture-3-lamp.jpg', mime: 'image/jpeg' },
    [GATE]: { filename: 'gate.jpg', mime: 'image/jpeg' },
    [VIDEO]: { filename: 'file-1-clip.mp4', mime: 'video/mp4', large: true },
  };
  const send = buildSendHalf({
    kernel: {
      clock: { now: () => '2026-11-16T18:00:00.000Z', nowMs: () => 0, after: () => () => undefined },
      log: { info: () => undefined, warn: () => undefined, error: () => undefined },
      redaction: { read: (text: string) => text },
    },
    ferrets: {
      get: async () => undefined,
      list: async () => [],
      turns: async () => ({ attachmentFile: async (id: string, name: string) => `/big/${id}/${name}` }),
      harness: async () => ({
        deliverFiles: async (files: readonly { name: string; folder: string }[]) => {
          for (const file of files) written.push({ name: file.name, folder: file.folder });
          return files.map(file => `/files/${file.folder}/${file.name}`);
        },
      }),
    },
    gate: { send: true, interrupt: true },
    boundaries: { markInterrupted: () => undefined },
    clock: { now: () => '2026-11-16T18:00:00.000Z' },
    queue: {},
    queueStore: {},
    ledger: { list: async () => [] },
    attachments: {
      lookup: async (_ferret: string, id: string) => ({ id, ...stored[id] }),
      download: async (_ferret: string, id: string) => ({
        attachment: { id, ...stored[id] },
        bytes: new Uint8Array([1]),
      }),
      list: async () => Object.entries(stored).map(([id, file]) => ({ id, ...file })),
    },
    channel: {},
    askedQuestion: async () => undefined,
  } as unknown as SendHalfDeps);
  return { deliver: send.deliverAttachments, written };
}

describe('the number belongs to the send, not to the stored file', () => {
  it('the same picture sent as 3 and later as 4: each message hands over the name it gave, the older path stays', async () => {
    const { deliver, written } = world();
    const first = await deliver(ID, [LAMP], undefined, ['picture-3-lamp.jpg']);
    const second = await deliver(ID, [LAMP], undefined, ['picture-4-lamp.jpg']);
    expect(first.map(file => file.path)).toEqual([`/files/${LAMP}/picture-3-lamp.jpg`]);
    expect(second.map(file => file.path)).toEqual([`/files/${LAMP}/picture-4-lamp.jpg`]);
    expect(written.map(file => file.name)).toEqual(['picture-3-lamp.jpg', 'picture-4-lamp.jpg']);
  });

  it('a message that names no file keeps the stored name, as before', async () => {
    const { deliver } = world();
    expect((await deliver(ID, [LAMP])).map(file => file.path)).toEqual([`/files/${LAMP}/picture-3-lamp.jpg`]);
  });

  it('the same picture twice in one message under 1 and 2 is two files, in the order given; the same pair twice is one', async () => {
    const { deliver } = world();
    const both = await deliver(ID, [LAMP, GATE, LAMP], undefined, [
      'picture-1-lamp.jpg',
      'picture-2-gate.jpg',
      'picture-2-lamp.jpg',
    ]);
    expect(both.map(file => file.path)).toEqual([
      `/files/${LAMP}/picture-1-lamp.jpg`,
      `/files/${GATE}/picture-2-gate.jpg`,
      `/files/${LAMP}/picture-2-lamp.jpg`,
    ]);
    const once = await deliver(ID, [LAMP, LAMP], undefined, ['picture-1-lamp.jpg', 'picture-1-lamp.jpg']);
    expect(once).toHaveLength(1);
  });

  it('the daemon cleans a name itself: a path in it never leaves the file’s folder', async () => {
    const { deliver, written } = world();
    const [file] = await deliver(ID, [LAMP], undefined, ['../../etc/picture-4-lamp.jpg']);
    expect(file?.path).toBe(`/files/${LAMP}/picture-4-lamp.jpg`);
    expect(written.at(-1)?.name).toBe('picture-4-lamp.jpg');
  });

  it('names for another number of files refuse the send before anything is written', async () => {
    const { deliver, written } = world();
    await expect(deliver(ID, [LAMP, GATE], undefined, ['picture-4-lamp.jpg'])).rejects.toThrow(/do not match/u);
    expect(written).toEqual([]);
  });

  it('a large file is handed where it lies, under its first name, and the same video twice is not refused', async () => {
    const { deliver, written } = world();
    const files = await deliver(ID, [VIDEO, VIDEO], undefined, ['file-1-clip.mp4', 'file-2-clip.mp4']);
    expect(files.map(file => file.path)).toEqual([`/big/${VIDEO}/file-1-clip.mp4`, `/big/${VIDEO}/file-1-clip.mp4`]);
    expect(written).toEqual([]);
  });

  it('a file named only by a token is handed under the token’s name (a number the store never heard)', async () => {
    const { deliver } = world();
    const files = await deliver(ID, [], `see %attachment:${'a'.repeat(10)}/picture-4-lamp.jpg please`);
    expect(files.map(file => file.path)).toEqual([`/files/${LAMP}/picture-4-lamp.jpg`]);
  });
});
