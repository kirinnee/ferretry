import { describe, expect, test } from 'bun:test';
import type { AttachmentSource } from '../../../contract/host.ts';
import {
  CANNOT_LOOK_DIRECTLY,
  cannotLookDirectly,
  fileOfToken,
  messageWithAttachments,
  parseMessageAttachments,
} from '../../../contract/turn-handoff.ts';
import {
  deliverNamed,
  inTheOrderGiven,
  NAMED_FILES_MOST,
  NAMED_TOKENS_MOST,
  namedTokens,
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
      { largeAt: new Map([[1, big]]), rest: ['att_a', 'att_c'] },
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

  test('a large file called by another number in this message says so on its line; the same video twice gives two lines', async () => {
    const answer = await splitLarge(
      source([]),
      ferrets('/s/F1/attachments/large/att_big/clip.mov'),
      'F1',
      ['att_big', 'att_big'],
      ['clip.mov', 'file-2-clip.mov'],
    );
    expect(answer.delivered).toEqual([
      { path: '/s/F1/attachments/large/att_big/clip.mov', mime: 'video/quicktime' },
      { path: '/s/F1/attachments/large/att_big/clip.mov', mime: 'video/quicktime', named: 'file-2-clip.mov' },
    ]);
    const text = messageWithAttachments('see', answer.delivered);
    expect(text).toContain('(video/quicktime) — In this message it is file-2-clip.mov — You cannot look');
    // The line still reads back as two files by path.
    expect(parseMessageAttachments(text).files.map(file => file.path)).toEqual([
      '/s/F1/attachments/large/att_big/clip.mov',
      '/s/F1/attachments/large/att_big/clip.mov',
    ]);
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
  const idOf = (letter: string): string => `att_${letter.repeat(64)}`;
  const short = (letter: string): string => letter.repeat(10);
  const token = (digits: string, name = 'clip.mov'): string => `%attachment:${digits}/${name}`;
  const path = (letter: string): string => `/s/F1/attachments/large/${idOf(letter)}/clip.mov`;
  const world = (letters: readonly string[], extra: readonly { id: string; filename: string }[] = []) => {
    const asked: string[][] = [];
    let reads = 0;
    return {
      asked,
      reads: () => reads,
      list: async () => {
        reads += 1;
        return [...letters.map(letter => ({ id: idOf(letter), filename: 'clip.mov' })), ...extra];
      },
      deliver: async (ids: readonly string[]) => {
        asked.push([...ids]);
        return ids.map(each => ({ path: `/s/F1/attachments/large/${each}/clip.mov`, mime: 'video/quicktime' }));
      },
    };
  };

  test('a short token, one with att_ and a whole id all fit the same ONE file; named and attached is once', async () => {
    const w = world(['a', 'b']);
    const words = `${token(short('b'))} ${token('att_' + short('b'))} ${token(idOf('b').slice(4))} ${token(short('a'))}`;
    expect(namedTokens(words)).toEqual([
      [short('b'), 'clip.mov'],
      [idOf('b').slice(4), 'clip.mov'],
      [short('a'), 'clip.mov'],
    ]);
    const got = await deliverNamed({ words, attached: [idOf('a')], list: w.list, deliver: w.deliver });
    expect(w.asked).toEqual([[idOf('b')]]);
    expect(got).toEqual([{ path: path('b'), mime: 'video/quicktime' }]);
  });

  test('a token that fits none, or two, of this ferret’s files is not proved: no path, no refusal', async () => {
    const none = world(['a']);
    expect(
      await deliverNamed({ words: token(short('c')), attached: [], list: none.list, deliver: none.deliver }),
    ).toEqual([]);
    expect(none.asked).toEqual([]);
    // Two files that start alike and share the name: the eight digits fit both.
    const idA = `att_abababab${'0'.repeat(56)}`;
    const idB = `att_abababab${'1'.repeat(56)}`;
    const twins = world(
      [],
      [
        { id: idA, filename: 'clip.mov' },
        { id: idB, filename: 'clip.mov' },
      ],
    );
    expect(
      await deliverNamed({ words: token('abababab'), attached: [], list: twins.list, deliver: twins.deliver }),
    ).toEqual([]);
    expect(twins.asked).toEqual([]);
    // …and a longer start tells them apart.
    expect(fileOfToken(await twins.list(), 'abababab0', 'clip.mov')?.id).toBe(idA);
    expect(fileOfToken(await twins.list(), 'abababab1', 'clip.mov')?.id).toBe(idB);
    // Fewer than eight digits is no token at all; text that only looks like one names nothing.
    expect(namedTokens(`%attachment:abcdef/x.bin and attachment:${short('a')}/x.bin`)).toEqual([]);
  });

  test('a message may call a file by another number than the store: a whole id proves it alone, a short start needs the same name without the number', () => {
    const lamp = { id: `att_${'a'.repeat(64)}`, filename: 'picture-3-lamp.jpg' };
    const list = [lamp, { id: `att_${'b'.repeat(64)}`, filename: 'gate.jpg' }];
    // the number of the token is not the store's: same content (whole id), the name is what is shown
    expect(fileOfToken(list, 'a'.repeat(64), 'picture-4-holiday.jpg')?.id).toBe(lamp.id);
    // a short start: the name must be the same once the number's prefix is off
    expect(fileOfToken(list, 'a'.repeat(10), 'picture-4-lamp.jpg')?.id).toBe(lamp.id);
    expect(fileOfToken(list, 'a'.repeat(10), 'lamp.jpg')?.id).toBe(lamp.id);
    expect(fileOfToken(list, 'a'.repeat(10), 'picture-4-holiday.jpg')).toBeUndefined();
  });

  test('the same file twice stands twice in the order given, each with its own copy', () => {
    const copies = [
      { path: '/f/a/picture-1-x.jpg', mime: 'image/jpeg' },
      { path: '/f/b/y.jpg', mime: 'image/jpeg' },
      { path: '/f/a/picture-2-x.jpg', mime: 'image/jpeg' },
    ];
    expect(inTheOrderGiven(['a', 'b', 'a'], { largeAt: new Map(), rest: ['a', 'b', 'a'] }, copies)).toEqual(copies);
  });

  test('a file that cannot be handed over takes no other file with it', async () => {
    const w = world(['a', 'b']);
    const got = await deliverNamed({
      words: `${token(short('a'))} ${token(short('b'))}`,
      attached: [],
      list: w.list,
      deliver: async ids => {
        if (ids.length > 1 || ids[0] === idOf('a')) throw new Error('gone from the disk');
        return await w.deliver(ids);
      },
    });
    expect(got).toEqual([{ path: path('b'), mime: 'video/quicktime' }]);
  });

  test('at most twenty files are added, and the list is read ONCE however many tokens there are', async () => {
    const digits = Array.from({ length: 26 }, (_, at) => at.toString(16).padStart(8, '0'));
    const w = world(
      [],
      digits.map(each => ({ id: `att_${each}${'0'.repeat(56)}`, filename: 'clip.mov' })),
    );
    await deliverNamed({
      words: digits.map(each => token(each)).join(' '),
      attached: [],
      list: w.list,
      deliver: w.deliver,
    });
    expect(w.asked[0]).toHaveLength(NAMED_FILES_MOST);
    expect(w.reads()).toBe(1);
  });

  test('thousands of made-up tokens cost one read and a bounded look, not one read each', async () => {
    const w = world(['a']);
    const words = Array.from({ length: 5_000 }, (_, at) =>
      token(at.toString(16).padStart(8, '0'), `n${String(at)}.bin`),
    ).join(' ');
    expect(namedTokens(words)).toHaveLength(NAMED_TOKENS_MOST);
    await deliverNamed({ words, attached: [], list: w.list, deliver: w.deliver });
    expect(w.reads()).toBe(1);
    // Words with no token read nothing at all.
    const quiet = world(['a']);
    await deliverNamed({ words: 'no token here', attached: [], list: quiet.list, deliver: quiet.deliver });
    expect(quiet.reads()).toBe(0);
  });

  test('the way there and back: the words come back exactly, so a queued message that is edited keeps them', () => {
    const words = `please watch ${token(short('a'))} again`;
    const sent = messageWithAttachments(words, [{ path: path('a'), mime: 'video/quicktime' }]);
    expect(parseMessageAttachments(sent).message).toBe(words);
    expect(parseMessageAttachments(sent).files).toEqual([{ path: path('a'), mime: 'video/quicktime' }]);
  });
});
