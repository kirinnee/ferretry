import { describe, expect, test } from 'bun:test';
import type { AttachmentSource } from '../../../contract/host.ts';
import {
  CANNOT_LOOK_DIRECTLY,
  cannotLookDirectly,
  messageWithAttachments,
  parseMessageAttachments,
} from '../../../contract/turn-handoff.ts';
import {
  deliverNamed,
  inTheOrderGiven,
  NAMED_FILES_MOST,
  namedFileIds,
  splitLarge,
} from '../../../daemon/lib/large-delivery.ts';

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
    // Only the video is surely unreadable: a kind nobody knows says nothing.
    expect(text.split(CANNOT_LOOK_DIRECTLY).length - 1).toBe(1);
    expect(parseMessageAttachments(text)).toEqual({ message: 'look at these\n\nplease', files });
  });

  test('the sentence is said only for kinds surely unreadable; JSON, source code and a kind nobody knows say nothing', () => {
    for (const mime of [
      'video/mp4',
      'audio/mpeg',
      'application/zip',
      'application/x-tar',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/msword',
      'application/x-msdownload',
      'application/x-mach-binary',
    ])
      expect(cannotLookDirectly(mime)).toBe(true);
    for (const mime of [
      'application/json',
      'application/yaml',
      'application/octet-stream',
      'application/x-nobody-knows',
      'application/pdf',
      'image/webp',
      'text/markdown',
      'text/x-rust',
      '',
    ])
      expect(cannotLookDirectly(mime)).toBe(false);
  });

  test('the files keep the order the person gave them, large ones included', () => {
    const big = { path: '/s/large/att_b/clip.mov', mime: 'video/quicktime' };
    const one = { path: '/s/att_a/a.png', mime: 'image/png' };
    const two = { path: '/s/att_c/c.png', mime: 'image/png' };
    const ordered = inTheOrderGiven(
      ['att_a', 'att_b', 'att_c'],
      new Map([['att_b', big]]),
      ['att_a', 'att_c'],
      [one, two],
    );
    expect(ordered).toEqual([one, big, two]);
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

describe('a file that is only named by a token is handed over by its path', () => {
  const id = (letter: string): string => `att_${letter.repeat(64)}`;
  const token = (letter: string, name = 'clip.mov'): string => `%attachment:${id(letter)}/${name}`;
  const path = (letter: string): string => `/s/F1/attachments/large/${id(letter)}/clip.mov`;
  const world = (known: readonly string[]) => {
    const asked: string[][] = [];
    return {
      asked,
      lookup: async (wanted: string) => (known.includes(wanted) ? { id: wanted } : undefined),
      deliver: async (ids: readonly string[]) => {
        asked.push([...ids]);
        return ids.map(each => ({ path: `/s/F1/attachments/large/${each}/clip.mov`, mime: 'video/quicktime' }));
      },
    };
  };

  test('named and attached is once; named only gets its path', async () => {
    const w = world([id('a'), id('b')]);
    const words = `compare ${token('a')} with ${token('b')} and ${token('b')} again`;
    expect(namedFileIds(words, [id('a')])).toEqual([id('b')]);
    const got = await deliverNamed({ words, attached: [id('a')], lookup: w.lookup, deliver: w.deliver });
    expect(w.asked).toEqual([[id('b')]]);
    expect(got).toEqual([{ path: path('b'), mime: 'video/quicktime' }]);
  });

  test('a token that finds nothing is left alone: no path, no refusal; a file that cannot be handed over is skipped too', async () => {
    const none = world([]);
    expect(await deliverNamed({ words: token('c'), attached: [], lookup: none.lookup, deliver: none.deliver })).toEqual(
      [],
    );
    expect(none.asked).toEqual([]);
    const broken = await deliverNamed({
      words: token('d'),
      attached: [],
      lookup: async () => ({}),
      deliver: async () => {
        throw new Error('it could not be read');
      },
    });
    expect(broken).toEqual([]);
    // Text that only looks like a token names nothing.
    expect(namedFileIds('%attachment:att_short/x.bin and attachment:' + id('a'), [])).toEqual([]);
  });

  test('at most twenty files are added', async () => {
    const letters = 'abcdefghijklmnopqrstuvwxyz'.split('');
    const w = world(letters.map(id));
    await deliverNamed({
      words: letters.map(letter => token(letter)).join(' '),
      attached: [],
      lookup: w.lookup,
      deliver: w.deliver,
    });
    expect(w.asked[0]).toHaveLength(NAMED_FILES_MOST);
  });

  test('the way there and back: the words come back exactly, so a queued message that is edited keeps them', () => {
    const words = `please watch ${token('a')} again`;
    const sent = messageWithAttachments(words, [{ path: path('a'), mime: 'video/quicktime' }]);
    expect(parseMessageAttachments(sent).message).toBe(words);
    expect(parseMessageAttachments(sent).files).toEqual([{ path: path('a'), mime: 'video/quicktime' }]);
  });
});
