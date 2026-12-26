import { describe, expect, test } from 'bun:test';
import type { AttachmentSource } from '../../../contract/host.ts';
import {
  CANNOT_LOOK_DIRECTLY,
  looksDirectly,
  messageWithAttachments,
  parseMessageAttachments,
} from '../../../contract/turn-handoff.ts';
import { splitLarge } from '../../../daemon/lib/large-delivery.ts';

describe('the words that hand files to the agent', () => {
  test('a kind the agent cannot look at gets one sentence beside its path, and the block reads back whole', () => {
    const files = [
      { path: '/s/F1/attachments/large/att_1/clip.mov', mime: 'video/quicktime' },
      { path: '/s/F1/attachments/att_2/shot.png', mime: 'image/png' },
      { path: '/s/F1/attachments/att_3/notes.txt', mime: 'text/plain' },
      { path: '/s/F1/attachments/att_4/report.pdf', mime: 'application/pdf' },
      { path: '/s/F1/attachments/large/att_5/data.bin', mime: 'application/octet-stream' },
    ];
    const text = messageWithAttachments('look at these\n\nplease', files);
    expect(text).toContain(`- /s/F1/attachments/large/att_1/clip.mov (video/quicktime) — ${CANNOT_LOOK_DIRECTLY}`);
    expect(text).toContain('- /s/F1/attachments/att_2/shot.png (image/png)\n');
    expect(text.split(CANNOT_LOOK_DIRECTLY).length - 1).toBe(2);
    expect(parseMessageAttachments(text)).toEqual({ message: 'look at these\n\nplease', files });
  });

  test('which kinds are looked at directly is a hint, never a gate', () => {
    expect(looksDirectly('image/webp')).toBe(true);
    expect(looksDirectly('text/markdown')).toBe(true);
    expect(looksDirectly('application/pdf')).toBe(true);
    expect(looksDirectly('video/mp4')).toBe(false);
    expect(looksDirectly('application/x-nobody-knows')).toBe(false);
  });

  test('a line in the old shape still reads', () => {
    const old = 'hi\n\nAttached files — open them from these paths:\n- /a/b.png (image/png)';
    expect(parseMessageAttachments(old).files).toEqual([{ path: '/a/b.png', mime: 'image/png' }]);
  });
});

describe('files above 32 MiB are handed over by path, never copied', () => {
  const source = (calls: string[]): AttachmentSource => ({
    lookup: async (_ferret, id) =>
      id === 'att_big'
        ? { id, filename: 'clip.mov', mime: 'video/quicktime', large: true }
        : { id, filename: 'a.png', mime: 'image/png' },
    download: async (_ferret, id) => {
      calls.push(`download ${id}`);
      return { attachment: { id, filename: 'a.png', mime: 'image/png' }, bytes: new Uint8Array(1) };
    },
  });
  const ferrets = (path: string | undefined) =>
    ({ turns: async () => ({ attachmentFile: async () => path }) }) as never;

  test('the large one is delivered by its proven path with no read; the rest go the ordinary way', async () => {
    const calls: string[] = [];
    const answer = await splitLarge(source(calls), ferrets('/s/F1/attachments/large/att_big/clip.mov'), 'F1', [
      'att_small',
      'att_big',
    ]);
    expect(answer.delivered).toEqual([{ path: '/s/F1/attachments/large/att_big/clip.mov', mime: 'video/quicktime' }]);
    expect(answer.rest).toEqual(['att_small']);
    expect(calls).toEqual([]);
  });

  test('a large file that is not there any more refuses the send in one sentence', async () => {
    const error = await splitLarge(source([]), ferrets(undefined), 'F1', ['att_big']).then(
      () => undefined,
      (caught: Error) => caught,
    );
    expect(error?.message).toContain('not on this computer any more');
  });
});
