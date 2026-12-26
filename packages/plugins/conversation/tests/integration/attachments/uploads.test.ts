import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, open, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileDoor } from '@ferretry/core-ferrets/contract';
import { diskRoot } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import type { AttachmentView } from '../../../contract/index.ts';
import { readRoute } from '../../../daemon/attachments/large/routes.ts';
import { RelayPace } from '../../../daemon/attachments/large/pace.ts';
import { type UploadNeeds, Uploads } from '../../../daemon/attachments/large/uploads.ts';

/**
 * The upload door over a REAL folder (the kernel's own fenced root) with an in-memory state and store: pieces, a piece
 * twice, a piece at the wrong place, a restart in the middle, a full disk in the middle, Cancel, two devices at one pace,
 * a file of 31 / 32 / 33 MiB, odd names, a kind nobody knows and a page that must not run.
 */

const MIB = 1024 * 1024;
const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');
const pattern = (size: number, seed = 7): Uint8Array => {
  const bytes = new Uint8Array(size);
  for (let at = 0; at < size; at += 1) bytes[at] = (at * 31 + seed + (at >> 8)) & 255;
  return bytes;
};

/** An in-memory `StatePort` for the four calls the door makes. */
function memoryState() {
  const files = new Map<string, unknown>();
  const key = (def: { name: string }, name?: string): string => `${def.name}/${name ?? ''}`;
  return {
    files,
    read: async (def: { name: string }, name?: string) => ({ ok: true as const, value: files.get(key(def, name)) }),
    write: async (def: { name: string }, value: unknown, name?: string) => {
      files.set(key(def, name), structuredClone(value));
    },
    list: async (def: { name: string }) =>
      [...files.keys()]
        .filter(entry => entry.startsWith(`${def.name}/`))
        .map(entry => entry.slice(def.name.length + 1)),
    remove: async (def: { name: string }, name?: string) => {
      files.delete(key(def, name));
    },
  };
}

function memoryStore() {
  const held = new Map<string, { view: AttachmentView; bytes: Uint8Array }>();
  return {
    held,
    upload: async (_ferret: string, input: { filename: string; mime: string; bytes: Uint8Array }) => {
      const digest = sha(input.bytes);
      const view: AttachmentView = {
        id: `att_${digest}`,
        filename: input.filename,
        mime: input.mime,
        size: input.bytes.length,
        sha256: digest,
        createdAt: '2026-12-26T00:00:00.000Z' as Instant,
      };
      held.set(view.id, { view, bytes: input.bytes });
      return view;
    },
    list: async () => [...held.values()].map(entry => entry.view),
    lookup: async (_ferret: string, id: string) => {
      const found = held.get(id);
      if (found === undefined) throw new Error('not found');
      return found.view;
    },
    download: async (_ferret: string, id: string) => {
      const found = held.get(id);
      if (found === undefined) throw new Error('not found');
      return { attachment: found.view, bytes: found.bytes };
    },
  };
}

interface World {
  readonly parent: string;
  readonly folder: string;
  readonly state: ReturnType<typeof memoryState>;
  readonly store: ReturnType<typeof memoryStore>;
  readonly clock: { now: number };
  readonly free: { bytes: number | undefined };
  readonly uploads: () => Uploads;
}

async function world(smallBytes?: number): Promise<World> {
  const parent = await mkdtemp(`${tmpdir()}/fy-uploads-`);
  parents.push(parent);
  const { root, folder } = await diskRoot(parent);
  const state = memoryState();
  const store = memoryStore();
  const clock = { now: Date.UTC(2026, 11, 26, 12, 0, 0) };
  const free: { bytes: number | undefined } = { bytes: 1e12 };
  let counter = 0;
  const pace = new RelayPace(() => clock.now);
  const needs: UploadNeeds = {
    state: state as never,
    doorOf: async () => fileDoor(root, async () => free.bytes),
    store: store as never,
    nowMs: () => clock.now,
    randomHex: () => {
      counter += 1;
      return counter.toString(16).padStart(32, '0');
    },
    pace,
  };
  // The door itself keeps no memory of an upload that matters: a "restart" is a new `Uploads` over the same disk and state.
  return { parent, folder, state, store, clock, free, uploads: () => new Uploads(needs, smallBytes) };
}

/** Sends `bytes` in pieces of 1 MiB from `from`; answers the last progress. */
async function send(uploads: Uploads, uploadId: string, bytes: Uint8Array, from = 0, to = bytes.length) {
  let last: Awaited<ReturnType<Uploads['piece']>> | undefined;
  for (let offset = from; offset < to; offset += MIB)
    last = await uploads.piece(
      'F1',
      uploadId,
      { offset, base64: b64(bytes.subarray(offset, Math.min(to, offset + MIB))) },
      'free',
    );
  if (last === undefined) throw new Error('nothing sent');
  return last;
}

/** The record as the daemon leaves it when it dies right after it began the check: phase `checking`, nothing else done. */
function crashInCheck(w: World, uploadId: string): void {
  const key = `attachment-upload/F1~${uploadId}`;
  w.state.files.set(key, { ...(w.state.files.get(key) as object), phase: 'checking' });
}

/** Finish answers at once; this waits for the check in the daemon and answers the file. */
async function finishAll(uploads: Uploads, uploadId: string): Promise<AttachmentView> {
  const checking = await uploads.finish('F1', uploadId);
  expect(checking.state).toBe('checking');
  await uploads.settled(uploadId);
  const done = await uploads.how('F1', uploadId);
  if (done.state !== 'done' || done.attachment === undefined)
    throw new Error(`not done: ${done.state} ${done.failure ?? ''}`);
  return done.attachment;
}

const begin = async (uploads: Uploads, bytes: Uint8Array, filename = 'clip.mov', mime = 'video/quicktime') =>
  await uploads.begin('F1', { filename, mime, size: bytes.length, first: sha(bytes.subarray(0, MIB)) });

const code = async (run: () => Promise<unknown>): Promise<string | undefined> => {
  try {
    await run();
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
};

describe('the upload door', () => {
  test('a large file is stored once at attachments/large/<id>/<name>, with a note, and the temp is gone', async () => {
    const w = await world(1.5 * MIB);
    const uploads = w.uploads();
    const bytes = pattern(3 * MIB + 123);
    const started = await begin(uploads, bytes);
    expect(started.next).toBe(0);
    expect((await send(uploads, started.uploadId, bytes)).next).toBe(bytes.length);
    const view = await finishAll(uploads, started.uploadId);
    expect(view.id).toBe(`att_${sha(bytes)}`);
    const stored = await readFile(`${w.folder}/attachments/large/${view.id}/clip.mov`);
    expect(sha(new Uint8Array(stored))).toBe(sha(bytes));
    expect(await readdir(`${w.folder}/uploads`)).toEqual([]);
    expect(w.store.held.size).toBe(0);
    expect([...w.state.files.keys()].some(entry => entry.startsWith('attachment-large/'))).toBe(true);
  });

  test('31, 32 and 33 MiB: up to 32 MiB goes the ordinary way, one byte more lies once in large', async () => {
    const w = await world();
    const uploads = w.uploads();
    const results: Record<number, boolean> = {};
    for (const size of [31 * MIB, 32 * MIB, 32 * MIB + 1, 33 * MIB]) {
      const bytes = pattern(size, size % 251);
      const started = await begin(uploads, bytes, `f${size}.bin`, 'application/octet-stream');
      await send(uploads, started.uploadId, bytes);
      const view = await finishAll(uploads, started.uploadId);
      results[size] =
        (await lstat(`${w.folder}/attachments/large/${view.id}/f${size}.bin`).catch(() => undefined)) !== undefined;
      expect(w.store.held.has(view.id)).toBe(!results[size]);
    }
    expect(results).toEqual({ [31 * MIB]: false, [32 * MIB]: false, [32 * MIB + 1]: true, [33 * MIB]: true });
  });

  test('a piece sent twice changes nothing; a piece at the wrong place is answered with the right place', async () => {
    const w = await world(MIB);
    const uploads = w.uploads();
    const bytes = pattern(3 * MIB);
    const started = await begin(uploads, bytes);
    const piece = (offset: number) => ({ offset, base64: b64(bytes.subarray(offset, offset + MIB)) });
    await uploads.piece('F1', started.uploadId, piece(0), 'free');
    expect((await uploads.piece('F1', started.uploadId, piece(0), 'free')).next).toBe(MIB);
    expect((await uploads.piece('F1', started.uploadId, piece(2 * MIB), 'free')).next).toBe(MIB);
    await uploads.piece('F1', started.uploadId, piece(MIB), 'free');
    await uploads.piece('F1', started.uploadId, piece(2 * MIB), 'free');
    // An earlier piece sent again after the later ones changes nothing, not even the running hash.
    expect((await uploads.piece('F1', started.uploadId, piece(0), 'free')).next).toBe(3 * MIB);
    expect((await uploads.how('F1', started.uploadId)).next).toBe(3 * MIB);
    const view = await finishAll(uploads, started.uploadId);
    expect(view.id).toBe(`att_${sha(bytes)}`);
  });

  test('after a restart in the middle the upload goes on where it was, and the file is whole', async () => {
    const w = await world(MIB);
    const bytes = pattern(3 * MIB + 5);
    const first = w.uploads();
    const started = await begin(first, bytes);
    await send(first, started.uploadId, bytes, 0, 2 * MIB);
    const second = w.uploads();
    expect((await second.how('F1', started.uploadId)).next).toBe(2 * MIB);
    // The same file chosen again finds the same upload.
    expect((await begin(second, bytes)).uploadId).toBe(started.uploadId);
    await second.settled(started.uploadId);
    await send(second, started.uploadId, bytes, 2 * MIB);
    const view = await finishAll(second, started.uploadId);
    expect(view.sha256).toBe(sha(bytes));
    // A lost answer to finish: asking again answers the same file.
    expect((await w.uploads().finish('F1', started.uploadId)).attachment?.id).toBe(view.id);
  });

  test('a full disk: refused before the first piece in one plain sentence, and again on the way', async () => {
    const w = await world(MIB);
    const uploads = w.uploads();
    w.free.bytes = 9_000_000_000;
    const error = await uploads
      .begin('F1', {
        filename: 'big.bin',
        mime: 'application/octet-stream',
        size: 12_000_000_000,
        first: sha(new Uint8Array(1)),
      })
      .then(
        () => undefined,
        (caught: { message: string; status: number }) => caught,
      );
    expect(error?.status).toBe(507);
    expect(error?.message).toContain('This file needs 12 GB. Only 9 GB are free, and Ferretry keeps 5 GB free.');
    // On the way: the disk fills after begin.
    w.free.bytes = 1e12;
    const bytes = pattern(3 * MIB);
    const started = await begin(uploads, bytes, 'x.bin');
    await send(uploads, started.uploadId, bytes, 0, MIB);
    w.free.bytes = 1000;
    expect(await code(async () => await send(uploads, started.uploadId, bytes, MIB, 2 * MIB))).toBe('upload_no_room');
    expect((await uploads.how('F1', started.uploadId)).next).toBe(MIB);
  });

  test('Cancel removes the temp and the record, and cancelling twice is fine', async () => {
    const w = await world(MIB);
    const uploads = w.uploads();
    const bytes = pattern(2 * MIB);
    const started = await begin(uploads, bytes);
    await send(uploads, started.uploadId, bytes, 0, MIB);
    await uploads.cancel('F1', started.uploadId);
    await uploads.cancel('F1', started.uploadId);
    expect(await readdir(`${w.folder}/uploads`)).toEqual([]);
    expect(await code(async () => await uploads.how('F1', started.uploadId))).toBe('upload_not_found');
  });

  test('two devices over the relay share one pace: the second piece at once is told to slow down', async () => {
    const w = await world(MIB);
    const uploads = w.uploads();
    const a = pattern(3 * MIB, 1);
    const b = pattern(3 * MIB, 2);
    const one = await begin(uploads, a, 'a.bin');
    const two = await begin(uploads, b, 'b.bin');
    const piece = (bytes: Uint8Array, offset: number) => ({
      offset,
      base64: b64(bytes.subarray(offset, offset + MIB)),
    });
    const go = await uploads.piece('F1', one.uploadId, piece(a, 0), 'relay');
    expect(go.waitMs).toBeGreaterThanOrEqual(0);
    await uploads.piece('F1', two.uploadId, piece(b, 0), 'relay');
    const third = await uploads.piece('F1', one.uploadId, piece(a, MIB), 'relay').then(
      () => undefined,
      (error: { status: number; code: string; extra?: { retryAfterMs: number } }) => error,
    );
    expect(third).toMatchObject({ status: 429, code: 'pace' });
    expect(third?.extra?.retryAfterMs).toBeGreaterThan(0);
    // After the time it asked for, the piece goes through; over a connection that is not the relay nothing waits.
    w.clock.now += (third?.extra?.retryAfterMs ?? 0) + 1;
    await uploads.piece('F1', one.uploadId, piece(a, MIB), 'relay');
    expect((await uploads.piece('F1', two.uploadId, piece(b, MIB), 'free')).waitMs).toBe(0);
  });

  test('an unfinished upload with no piece for 24 hours is swept, temp and record', async () => {
    const w = await world(MIB);
    const uploads = w.uploads();
    const bytes = pattern(2 * MIB);
    const started = await begin(uploads, bytes);
    await send(uploads, started.uploadId, bytes, 0, MIB);
    w.clock.now += 23 * 3600_000;
    expect(await uploads.sweep()).toBe(0);
    w.clock.now += 2 * 3600_000;
    expect(await uploads.sweep()).toBe(1);
    expect(await readdir(`${w.folder}/uploads`)).toEqual([]);
  });

  test('a name with odd characters is stored under a plain name; a kind nobody knows is kept as it came', async () => {
    const w = await world(MIB);
    const uploads = w.uploads();
    const bytes = pattern(2 * MIB);
    const started = await uploads.begin('F1', {
      filename: '../../etc/pass wd ünï 💥 <script>.xyz',
      mime: 'application/x-nobody-knows',
      size: bytes.length,
      first: sha(bytes.subarray(0, MIB)),
    });
    await send(uploads, started.uploadId, bytes);
    const view = await finishAll(uploads, started.uploadId);
    expect(view.filename).not.toMatch(/[/\\<>\s]/u);
    expect(view.mime).toBe('application/x-nobody-knows');
    const found = await readdir(`${w.folder}/attachments/large/${view.id}`);
    expect(found).toEqual([view.filename]);
    expect((await lstat(`${w.parent}/etc`).catch(() => undefined)) === undefined).toBe(true);
  });

  test('the list is newest first and says when a note has no file any more', async () => {
    const w = await world(MIB);
    const uploads = w.uploads();
    const first = pattern(2 * MIB, 1);
    const second = pattern(2 * MIB, 2);
    const one = await begin(uploads, first, 'one.bin');
    await send(uploads, one.uploadId, first);
    await finishAll(uploads, one.uploadId);
    w.clock.now += 1000;
    const two = await begin(uploads, second, 'two.bin');
    await send(uploads, two.uploadId, second);
    const view = await finishAll(uploads, two.uploadId);
    expect((await uploads.list('F1')).map(file => file.filename)).toEqual(['two.bin', 'one.bin']);
    await rm(`${w.folder}/attachments/large/${view.id}`, { recursive: true });
    const after = await uploads.list('F1');
    expect(after.find(file => file.filename === 'two.bin')?.present).toBe(false);
    expect(after.find(file => file.filename === 'one.bin')?.present).toBe(true);
  });

  test('an HTML file is read back as plain bytes, never as a page', async () => {
    const w = await world(MIB);
    const uploads = w.uploads();
    const page = new TextEncoder().encode('<html><script>alert(1)</script></html>'.repeat(60000));
    const started = await begin(uploads, page, 'page.html', 'text/html');
    await send(uploads, started.uploadId, page);
    const view = await finishAll(uploads, started.uploadId);
    const call = (range: string) =>
      ({
        request: { headers: new Map([['range', range]]), arrival: { kind: 'local', privileged: false } },
        params: new Map([
          ['ferretId', 'F1'],
          ['attachmentId', view.id],
        ]),
      }) as never;
    const answer = await readRoute(uploads)(call('bytes=0-99'));
    expect(answer.status).toBe(206);
    expect(answer.headers.get('content-type')).toBe('application/octet-stream');
    expect(answer.headers.get('content-disposition')).toBe('attachment');
    expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
    expect(answer.headers.get('content-security-policy')).toContain('sandbox');
    expect(new TextDecoder().decode((answer as { bytes: Uint8Array }).bytes)).toBe(
      new TextDecoder().decode(page.subarray(0, 100)),
    );
  });

  test('the unfinished file lies outside attachments, and with the folder of the ferret gone the upload is gone', async () => {
    const w = await world(MIB);
    const uploads = w.uploads();
    const bytes = pattern(2 * MIB);
    const started = await begin(uploads, bytes);
    await send(uploads, started.uploadId, bytes, 0, MIB);
    expect(await readdir(`${w.folder}/uploads`)).toEqual([started.uploadId]);
    expect(await lstat(`${w.folder}/attachments`).catch(() => undefined)).toBeUndefined();
    await rm(w.folder, { recursive: true });
    expect(await code(async () => await uploads.how('F1', started.uploadId))).toBe('upload_not_found');
  });

  test('finish answers checking at once and the check ends in done', async () => {
    const w = await world(MIB);
    const uploads = w.uploads();
    const bytes = pattern(3 * MIB);
    const started = await begin(uploads, bytes);
    await send(uploads, started.uploadId, bytes);
    expect((await uploads.finish('F1', started.uploadId)).state).toBe('checking');
    await uploads.settled(started.uploadId);
    expect((await uploads.how('F1', started.uploadId)).state).toBe('done');
  });

  test('a restart in the middle of the check starts it again', async () => {
    const w = await world(MIB);
    const bytes = pattern(3 * MIB);
    const first = w.uploads();
    const started = await begin(first, bytes);
    await send(first, started.uploadId, bytes);
    // The daemon dies right after it wrote "checking" and before the check ended (the old process runs no more).
    crashInCheck(w, started.uploadId);
    // The daemon restarts: a new door finds the record in phase checking and goes on.
    const second = w.uploads();
    await second.resume();
    await second.settled(started.uploadId);
    const done = await second.how('F1', started.uploadId);
    expect(done.state).toBe('done');
    expect(done.attachment?.id).toBe(`att_${sha(bytes)}`);
  });

  test('after a restart in the middle of receiving, how far says reading, takes no piece, then goes on', async () => {
    const w = await world(MIB);
    const bytes = pattern(3 * MIB);
    const first = w.uploads();
    const started = await begin(first, bytes);
    await send(first, started.uploadId, bytes, 0, MIB);
    const second = w.uploads();
    const reading = await second.how('F1', started.uploadId);
    expect(reading.state).toBe('reading');
    await second.settled(started.uploadId);
    expect((await second.how('F1', started.uploadId)).state).toBe('receiving');
    await send(second, started.uploadId, bytes, MIB);
    expect((await finishAll(second, started.uploadId)).sha256).toBe(sha(bytes));
  });

  test('a file damaged on the disk before the check is not kept, and the answer says so', async () => {
    const w = await world(MIB);
    const uploads = w.uploads();
    const bytes = pattern(3 * MIB);
    const started = await begin(uploads, bytes);
    await send(uploads, started.uploadId, bytes);
    const handle = await open(`${w.folder}/uploads/${started.uploadId}`, 'r+');
    await handle.write(new Uint8Array([1, 2, 3, 4]), 0, 4, 100);
    await handle.close();
    await uploads.finish('F1', started.uploadId);
    await uploads.settled(started.uploadId);
    const answer = await uploads.how('F1', started.uploadId);
    expect(answer.state).toBe('failed');
    expect(answer.failure).toContain('Send it again');
    expect(await readdir(`${w.folder}/uploads`)).toEqual([]);
  });

  test('a place that is taken (the same file sent before) is success with the file that is there', async () => {
    const w = await world(MIB);
    const uploads = w.uploads();
    const bytes = pattern(3 * MIB);
    const one = await begin(uploads, bytes, 'same.bin');
    await send(uploads, one.uploadId, bytes);
    const view = await finishAll(uploads, one.uploadId);
    // Sent again after the record is gone: a new upload, the same id and name.
    await uploads.cancel('F1', one.uploadId);
    const two = await begin(uploads, bytes, 'same.bin');
    expect(two.uploadId).not.toBe(one.uploadId);
    await send(uploads, two.uploadId, bytes);
    expect((await finishAll(uploads, two.uploadId)).id).toBe(view.id);
    expect(await readdir(`${w.folder}/uploads`)).toEqual([]);
    expect((await uploads.list('F1')).length).toBe(1);
  });

  test('a restart in the middle of the check goes on by the first question of an app, without the daemon being told', async () => {
    const w = await world(MIB);
    const bytes = pattern(3 * MIB);
    const first = w.uploads();
    const started = await begin(first, bytes);
    await send(first, started.uploadId, bytes);
    crashInCheck(w, started.uploadId);
    const second = w.uploads();
    expect((await second.how('F1', started.uploadId)).state).toBe('checking');
    await second.settled(started.uploadId);
    expect((await second.how('F1', started.uploadId)).state).toBe('done');
  });
});
