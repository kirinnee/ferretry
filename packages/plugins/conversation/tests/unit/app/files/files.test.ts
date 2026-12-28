import { describe, expect, test } from 'bun:test';
import type { StoredFile } from '../../../../contract/index.ts';
import { DaemonCallError } from '../../../../app/composer/seam.ts';
import { attachmentProof } from '../../../../app/files/attachment-proof.ts';
import { forgetFileLists, sharedFileList } from '../../../../app/files/stored-file-lookup.ts';
import { matchingFiles } from '../../../../app/files/chat-files-menu.tsx';
import { READ_PIECE_BYTES, readStoredFile } from '../../../../app/files/file-reader.ts';
import {
  announceFilesChanged,
  displayType,
  fileKey,
  fileKindOf,
  fileToken,
} from '../../../../app/files/stored-files.ts';
import { fakeClient, refusal } from '../../../support/app/fake-client.ts';

const ID = `att_${'ab'.repeat(32)}`;
const OTHER = `att_${'cd'.repeat(32)}`;
const file = (over: Partial<StoredFile> = {}): StoredFile => ({
  id: ID,
  filename: 'My clip (1).mov',
  mime: 'video/quicktime',
  size: 5_000_000_000,
  createdAt: '2026-12-26T00:00:00.000Z' as StoredFile['createdAt'],
  large: true,
  present: true,
  ...over,
});

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

describe('what a stored file is to look at', () => {
  test('a picture, a clip, a song, a PDF and a text are shown; a page, a vector picture and an unknown kind are bytes', () => {
    expect(fileKindOf('image/png')).toBe('image');
    expect(fileKindOf('video/quicktime')).toBe('video');
    expect(fileKindOf('audio/mpeg')).toBe('audio');
    expect(fileKindOf('application/pdf')).toBe('pdf');
    expect(fileKindOf('text/markdown')).toBe('text');
    expect(fileKindOf('application/json')).toBe('text');
    // An HTML file must not run; an SVG is active content; a kind nobody knows is just bytes.
    expect(fileKindOf('text/html')).toBe('other');
    expect(fileKindOf('image/svg+xml')).toBe('other');
    expect(fileKindOf('application/x-nobody-knows')).toBe('other');
    expect(displayType('text/html')).toBe('application/octet-stream');
    expect(displayType('text/markdown; charset=utf-8')).toBe('text/plain');
    expect(displayType('video/mp4')).toBe('video/mp4');
  });

  test('the key and the token are the id and the name the agent was handed it under', () => {
    expect(fileKey(file())).toBe('ababababab/My-clip-1-.mov');
    expect(fileToken(file({ filename: 'clip.mov' }))).toBe('%attachment:ababababab/clip.mov');
  });

  test('"Files in this chat" finds a file by part of its name, every word of it', () => {
    const list = [file({ filename: 'Holiday film.mov' }), file({ id: OTHER, filename: 'budget 2026.pdf' })];
    expect(matchingFiles(list, '').length).toBe(2);
    expect(matchingFiles(list, 'FILM').map(entry => entry.filename)).toEqual(['Holiday film.mov']);
    expect(matchingFiles(list, 'budget pdf').map(entry => entry.filename)).toEqual(['budget 2026.pdf']);
    expect(matchingFiles(list, 'nothing')).toEqual([]);
  });
});

describe('loading a stored file whole, in ranges', () => {
  const bytesOf = (size: number): Uint8Array => Uint8Array.from({ length: size }, (_, at) => at & 255);

  test('asks for the next 4 MiB each time and tells the progress', async () => {
    const size = READ_PIECE_BYTES * 2 + 10;
    const whole = bytesOf(size);
    const client = fakeClient({
      'GET /v1/ferrets/:ferretId/attachments/:attachmentId/bytes': call => {
        const [from, to] = (call.headers.range ?? '').replace('bytes=', '').split('-').map(Number) as [number, number];
        return whole.slice(from, to + 1);
      },
    });
    const progress: number[] = [];
    const parts = await readStoredFile(client, 'F1', ID, size, { progress: loaded => progress.push(loaded) });
    expect(client.calls.map(call => call.headers.range)).toEqual([
      `bytes=0-${READ_PIECE_BYTES - 1}`,
      `bytes=${READ_PIECE_BYTES}-${2 * READ_PIECE_BYTES - 1}`,
      `bytes=${2 * READ_PIECE_BYTES}-${size - 1}`,
    ]);
    expect(progress).toEqual([0, READ_PIECE_BYTES, 2 * READ_PIECE_BYTES, size]);
    expect(parts.reduce((sum, part) => sum + part.size, 0)).toBe(size);
  });

  test('a 30 MiB file that is slowed again and again still loads: slow answers count only in a row, and the wait is the one the daemon names', async () => {
    const size = READ_PIECE_BYTES * 8;
    let call = 0;
    const client = fakeClient({
      'GET /v1/ferrets/:ferretId/attachments/:attachmentId/bytes': ({ headers }) => {
        call += 1;
        if (call % 3 !== 0) throw new DaemonCallError(429, 'pace', 'Slow down.', { retryAfterMs: 700 });
        const [from, to] = (headers.range ?? '').replace('bytes=', '').split('-').map(Number) as [number, number];
        return new Uint8Array(to - from + 1);
      },
    });
    const waits: number[] = [];
    const parts = await readStoredFile(client, 'F1', ID, size, { wait: async ms => void waits.push(ms) });
    expect(parts.reduce((sum, part) => sum + part.size, 0)).toBe(size);
    expect(waits.length).toBeGreaterThanOrEqual(16);
    expect(new Set(waits)).toEqual(new Set([700]));
    // Slow for ever is not a load: it ends, in the daemon's own sentence.
    const stuck = fakeClient({
      'GET /v1/ferrets/:ferretId/attachments/:attachmentId/bytes': () => {
        throw new DaemonCallError(429, 'pace', 'Slow down: files go at a steady pace so the chats keep working.');
      },
    });
    await expect(readStoredFile(stuck, 'F1', ID, 10, { wait: async () => undefined })).rejects.toMatchObject({
      status: 429,
    });
  });

  test('a connection lost on the way asks for the same piece again, and the load goes on', async () => {
    let tries = 0;
    const client = fakeClient({
      'GET /v1/ferrets/:ferretId/attachments/:attachmentId/bytes': () => {
        tries += 1;
        if (tries <= 2)
          throw new DaemonCallError(
            0,
            'carrier_outage',
            'The connection to this machine was lost before it answered.',
            undefined,
            true,
          );
        return new Uint8Array(10);
      },
    });
    const waits: number[] = [];
    const parts = await readStoredFile(client, 'F1', ID, 10, { wait: async ms => void waits.push(ms) });
    expect(parts.reduce((sum, part) => sum + part.size, 0)).toBe(10);
    expect(waits).toHaveLength(2);
  });

  test('a piece the daemon says is too fast is asked for again after a wait; a full day ends it in the daemon’s sentence', async () => {
    let tries = 0;
    const client = fakeClient({
      'GET /v1/ferrets/:ferretId/attachments/:attachmentId/bytes': () => {
        tries += 1;
        if (tries === 1) throw refusal(429, 'pace', 'Slow down.');
        return new Uint8Array(10);
      },
    });
    const waits: number[] = [];
    await readStoredFile(client, 'F1', ID, 10, { wait: async ms => void waits.push(ms) });
    expect(waits).toEqual([1500]);
    const full = fakeClient({
      'GET /v1/ferrets/:ferretId/attachments/:attachmentId/bytes': () => {
        throw refusal(429, 'upload_paused', 'The relay is nearly full for today.');
      },
    });
    await expect(readStoredFile(full, 'F1', ID, 10)).rejects.toMatchObject({
      message: 'The relay is nearly full for today.',
    });
  });

  test('a short, empty or wrong answer is never shown as the whole file', async () => {
    const client = fakeClient({ 'GET /v1/ferrets/:ferretId/attachments/:attachmentId/bytes': () => new Uint8Array(0) });
    await expect(readStoredFile(client, 'F1', ID, 10)).rejects.toBeInstanceOf(DaemonCallError);
  });
});

describe('Conversation proves its own %attachment: tokens from the list of stored files', () => {
  const list = [file(), file({ id: OTHER, filename: 'gone.bin', mime: 'application/octet-stream', present: false })];
  const route = 'GET /v1/ferrets/:ferretId/attachments';

  test('a listed file is open and named; one that is not on this computer, or not listed, is a tombstone; before a read it is undefined', async () => {
    const client = fakeClient({ [route]: () => ({ files: list }) });
    const shown: unknown[] = [];
    const proof = attachmentProof(client, 'd1', target => void shown.push(target));
    const scope = { ferret: 'F1' };
    expect(proof.prove(fileKey(list[0] as StoredFile), scope)).toBeUndefined();
    const stop = proof.watch(scope);
    proof.want?.(
      [fileKey(list[0] as StoredFile), fileKey(list[1] as StoredFile), `att_${'ee'.repeat(32)}/x.bin`],
      scope,
    );
    await flush();
    expect(proof.prove(fileKey(list[0] as StoredFile), scope)).toEqual({
      key: fileKey(list[0] as StoredFile),
      state: 'open',
      title: 'My clip (1).mov',
    });
    expect(proof.prove(fileKey(list[1] as StoredFile), scope)?.state).toBe('closed');
    expect(proof.prove(`att_${'ee'.repeat(32)}/x.bin`, scope)?.state).toBe('closed');
    // A press shows the file beside the chat; a file that is not there opens nothing.
    proof.open?.(fileKey(list[0] as StoredFile), scope);
    proof.open?.(fileKey(list[1] as StoredFile), scope);
    await flush();
    expect(shown).toEqual([{ daemon: 'd1', ferret: 'F1', file: list[0] }]);
    stop();
  });

  test('a token is read by ONE rule: att_ may stand or not, 8 digits or more, and it must fit exactly one file', async () => {
    const twinA = file({ id: `att_abababab${'0'.repeat(56)}`, filename: 'twin.mov' });
    const twinB = file({ id: `att_abababab${'1'.repeat(56)}`, filename: 'twin.mov' });
    const client = fakeClient({ [route]: () => ({ files: [file(), twinA, twinB] }) });
    const proof = attachmentProof(client, 'd1');
    const scope = { ferret: 'F1' };
    const stop = proof.watch(scope);
    const keys = [
      'abababababab/My-clip-1-.mov',
      `att_${'ab'.repeat(32)}/My-clip-1-.mov`,
      'ababab/My-clip-1-.mov',
      'abababab/twin.mov',
      'abababab0/twin.mov',
      `${'ee'.repeat(5)}/My-clip-1-.mov`,
      `att_${'ee'.repeat(32)}/My-clip-1-.mov`,
    ] as const;
    proof.want?.(keys, scope);
    await flush();
    const state = (key: string) => proof.prove(key, scope)?.state;
    // 12 digits, and the whole id: the same one file; the answer keeps the key as asked.
    expect(proof.prove(keys[0], scope)).toMatchObject({ key: keys[0], state: 'open', title: 'My clip (1).mov' });
    expect(state(keys[1])).toBe('open');
    // Fewer than eight digits, two files that fit, or none that fit: not proved, the token stays as written.
    expect(state(keys[2])).toBeUndefined();
    expect(state(keys[3])).toBeUndefined();
    expect(state(keys[5])).toBeUndefined();
    // A longer start tells the twins apart; a WHOLE id the complete list lacks is proved gone.
    expect(state(keys[4])).toBe('open');
    expect(state(keys[6])).toBe('closed');
    stop();
  });

  test('a message may call the same content by another number or name than the store: its token is proved by the id and shows the name it wrote', async () => {
    const lamp = file({ filename: 'picture-3-lamp.jpg', mime: 'image/jpeg', large: false });
    const client = fakeClient({ [route]: () => ({ files: [lamp] }) });
    const proof = attachmentProof(client, 'd1');
    const scope = { ferret: 'F1' };
    const stop = proof.watch(scope);
    // The whole id proves the content whatever name the token carries; the name is what is shown.
    const whole = `${ID}/picture-4-holiday.jpg`;
    // A short start needs the name without its number: lamp.jpg is the same name as picture-3-lamp.jpg.
    const short = `${'ab'.repeat(5)}/picture-4-lamp.jpg`;
    const other = `${'ab'.repeat(5)}/picture-4-holiday.jpg`;
    proof.want?.([whole, short, other], scope);
    await flush();
    expect(proof.prove(whole, scope)).toMatchObject({ state: 'open', title: 'holiday.jpg' });
    expect(proof.prove(short, scope)).toMatchObject({ state: 'open', title: 'lamp.jpg' });
    expect(proof.prove(other, scope)?.state).toBeUndefined();
    stop();
  });

  test('a file added on this device is read again at once', async () => {
    let current: readonly StoredFile[] = [];
    const client = fakeClient({ [route]: () => ({ files: current }) });
    const proof = attachmentProof(client, 'd1');
    const scope = { ferret: 'F1' };
    const stop = proof.watch(scope);
    await flush();
    // A WHOLE id the complete list lacks is proved gone; a short start that fits none proves nothing.
    const key = `${ID}/My-clip-1-.mov`;
    proof.want?.([key], scope);
    await flush();
    expect(proof.prove(key, scope)?.state).toBe('closed');
    current = [file()];
    announceFilesChanged();
    await flush();
    expect(proof.prove(key, scope)?.state).toBe('open');
    stop();
  });
});

describe('the cards under the messages share one read of the chat’s files', () => {
  test('two cards of one chat read the list once, quietly; a file added on this device makes the next ask read again', async () => {
    const seen: { route: string; quiet?: boolean }[] = [];
    const client = {
      call: async (route: string, init?: { quiet?: boolean }) => {
        seen.push({ route, ...(init?.quiet === undefined ? {} : { quiet: init.quiet }) });
        return { files: [file()] };
      },
    } as never;
    const [one, two] = await Promise.all([sharedFileList(client, 'F1'), sharedFileList(client, 'F1')]);
    expect(one).toBe(two);
    expect(seen).toEqual([{ route: 'GET /v1/ferrets/:ferretId/attachments', quiet: true }]);
    forgetFileLists(client);
    await sharedFileList(client, 'F1');
    expect(seen).toHaveLength(2);
    // Another chat is its own read.
    await sharedFileList(client, 'F2');
    expect(seen).toHaveLength(3);
  });
});
