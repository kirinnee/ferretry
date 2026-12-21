/** A fence or detach names the proved source only if every byte from the saved offset to the end was read in ONE verified generation. */
import { expect, test } from 'bun:test';
import type { BusPayload } from '@ferretry/kernel/contract/bus';
import { READ_CHUNK_BYTES } from '../../../tail/lib/taps.ts';
import type { TailHost } from '../../../tail/lib/host.ts';
import { line, memoryFiles, placingTranslator, settle, tailRig } from './support.ts';

const FILE = '/demo/a.jsonl';
const attach = { ferretId: 'oak', harness: 'fake', file: FILE };
const call = (host: TailHost, method: string, body: BusPayload) => {
  const handler = host.handlers[method];
  if (handler === undefined) throw new Error('the test host must serve the method');
  return handler(body);
};
const ids = (r: ReturnType<typeof tailRig>) =>
  (r.db.raw.query('SELECT record_id FROM tail_log ORDER BY g').all() as { record_id: string }[]).map(
    row => row.record_id,
  );
const gapTexts = (r: ReturnType<typeof tailRig>) =>
  (r.db.raw.query("SELECT record_id FROM tail_log WHERE record_id LIKE '%gap%'").all() as unknown[]).length;
type Reply = { ok: boolean; value?: { source?: string; unread?: true; generation?: number } };
/** Three lines of a little over a third of a chunk each: one pass needs two reads. The last 4096 bytes of a line end with its `tail`. */
const big = (id: string, tail: string): string => line(id, `${'x'.repeat(READ_CHUNK_BYTES / 2.5)}${tail}`);

for (const ending of ['fence', 'detach'] as const) {
  test(`${ending}: a same-inode truncate and regrow BETWEEN CHUNKS of one pass that changes the last committed line certifies nothing`, async () => {
    const files = memoryFiles({ sourced: true });
    let datas = 0;
    let armed = false;
    const r = tailRig({
      files: {
        ...files,
        watch: () => () => {},
        read: async (file, from, max) => {
          if (max > 0 && armed) {
            datas += 1;
            // After the first chunk was read, the file is written over in place: line 2 is another line, the size is the same.
            if (datas === 2) files.truncate(FILE, big('l1', 'one') + big('m2', 'new') + big('l3', 'six'));
          }
          return files.read(file, from, max);
        },
      },
      translators: () => placingTranslator,
    });
    files.append(FILE, '');
    await call(r.host, 'tails.attach', attach);
    await settle();
    files.append(FILE, big('l1', 'one') + big('l2', 'two') + big('l3', 'six'));
    armed = true;
    const first = (await call(r.host, `tails.${ending}`, { ferretId: 'oak' })) as unknown as Reply;
    const second = (await call(r.host, `tails.${ending}`, { ferretId: 'oak' })) as unknown as Reply;
    await r.host.stop();
    expect(datas).toBeGreaterThanOrEqual(2);
    // The replacement row is read, the lost bytes are said, and the pass that found it certified nothing.
    expect(ids(r)).toContain('m2');
    expect(gapTexts(r)).toBeGreaterThan(0);
    if (ending === 'fence') {
      expect(first.ok).toBe(false);
      expect(second.ok).toBe(true);
      expect(second.value?.generation).toBeGreaterThan(0);
    } else {
      expect(first.value?.source).toBeUndefined();
      expect(first.value?.unread).toBe(true);
    }
  });

  test(`${ending}: a truncation BELOW the saved offset is a gap and certifies nothing until a fresh verified read`, async () => {
    const files = memoryFiles({ sourced: true });
    const r = tailRig({ files: { ...files, watch: () => () => {} }, translators: () => placingTranslator });
    files.append(FILE, line('one'));
    await call(r.host, 'tails.attach', attach);
    await settle();
    const clean = (await call(r.host, 'tails.fence', { ferretId: 'oak' })) as unknown as Reply;
    expect(clean.ok).toBe(true);
    files.append(FILE, line('unread')); // appended, never read
    files.truncate(FILE, ''); // and then the file is cut to nothing: the unread bytes are lost
    const gapsBefore = gapTexts(r);
    const first = (await call(r.host, `tails.${ending}`, { ferretId: 'oak' })) as unknown as Reply;
    const gaps = gapTexts(r);
    if (ending === 'fence') {
      files.append(FILE, line('fresh'));
      const second = (await call(r.host, 'tails.fence', { ferretId: 'oak' })) as unknown as Reply;
      await r.host.stop();
      expect(first.ok).toBe(false);
      expect(second.ok).toBe(true);
      expect(second.value?.generation).toBeGreaterThan(0);
      expect(ids(r)).toContain('fresh');
    } else {
      await r.host.stop();
      expect(first.value?.source).toBeUndefined();
      expect(first.value?.unread).toBe(true);
    }
    expect(gaps).toBeGreaterThan(gapsBefore);
  });
}

for (const ending of ['fence', 'detach'] as const) {
  test(`${ending}: a short read that returns only the lead-in never lets the retry go past the saved offset unverified`, async () => {
    const files = memoryFiles({ sourced: true });
    const first = line('one');
    let shorted = false;
    const r = tailRig({
      files: {
        ...files,
        watch: () => () => {},
        read: async (file, from, max) => {
          const real = await files.read(file, from, max);
          // The first data read after the checkpoint: the adapter hands back ONLY the lead-in but reports the full size; then the file
          // is written over in place (the checkpoint line changes, the size does not) and grows by one line.
          if (max > 0 && !shorted && real.ok && from < first.length && real.value.size > first.length) {
            shorted = true;
            files.truncate(FILE, line('xyz') + line('two'));
            return { ...real, value: { ...real.value, bytes: real.value.bytes.slice(0, first.length - from) } };
          }
          return real;
        },
      },
      translators: () => placingTranslator,
    });
    files.append(FILE, first);
    await call(r.host, 'tails.attach', attach);
    await settle();
    expect(((await call(r.host, 'tails.fence', { ferretId: 'oak' })) as unknown as Reply).ok).toBe(true);
    files.append(FILE, line('two'));
    const answer = (await call(r.host, `tails.${ending}`, { ferretId: 'oak' })) as unknown as Reply;
    await r.host.stop();
    expect(shorted).toBe(true);
    // The rewritten checkpoint line is read again from the start and the loss is said; nothing is certified by that pass.
    expect(ids(r)).toContain('xyz');
    expect(gapTexts(r)).toBeGreaterThan(0);
    if (ending === 'fence') expect(answer.ok).toBe(false);
    else {
      expect(answer.value?.source).toBeUndefined();
      expect(answer.value?.unread).toBe(true);
    }
  });
}

test('a reader that keeps answering with only the lead-in ends the pass uncertified', async () => {
  const files = memoryFiles({ sourced: true });
  const first = line('one');
  let armed = false;
  const r = tailRig({
    files: {
      ...files,
      watch: () => () => {},
      read: async (file, from, max) => {
        const real = await files.read(file, from, max);
        if (armed && max > 0 && real.ok && from < first.length) {
          return { ...real, value: { ...real.value, bytes: real.value.bytes.slice(0, first.length - from) } };
        }
        return real;
      },
    },
    translators: () => placingTranslator,
  });
  files.append(FILE, first);
  await call(r.host, 'tails.attach', attach);
  await settle();
  expect(((await call(r.host, 'tails.fence', { ferretId: 'oak' })) as unknown as Reply).ok).toBe(true);
  files.append(FILE, line('two'));
  armed = true;
  const answer = (await call(r.host, 'tails.detach', { ferretId: 'oak' })) as unknown as Reply;
  await r.host.stop();
  expect(answer.value?.source).toBeUndefined();
  expect(answer.value?.unread).toBe(true);
});

for (const ending of ['fence', 'detach'] as const) {
  test(`${ending}: a lead-in-only answer to a size beyond the saved offset is truncation evidence the verified retry cannot clear`, async () => {
    const files = memoryFiles({ sourced: true });
    const first = line('one');
    let shorted = false;
    const r = tailRig({
      files: {
        ...files,
        watch: () => () => {},
        read: async (file, from, max) => {
          const real = await files.read(file, from, max);
          // The first data read after the checkpoint reports the OLD size but returns only the lead-in (the file was cut back to the
          // checkpoint between its stat and its bytes); before the retry an equal-length row is appended to the same inode.
          if (max > 0 && !shorted && real.ok && from < first.length && real.value.size > first.length) {
            shorted = true;
            files.truncate(FILE, first + line('new'));
            return { ...real, value: { ...real.value, bytes: real.value.bytes.slice(0, first.length - from) } };
          }
          return real;
        },
      },
      translators: () => placingTranslator,
    });
    files.append(FILE, first);
    await call(r.host, 'tails.attach', attach);
    await settle();
    expect(((await call(r.host, 'tails.fence', { ferretId: 'oak' })) as unknown as Reply).ok).toBe(true);
    files.append(FILE, line('old')); // unread, then lost
    const gapsBefore = gapTexts(r);
    const answer = (await call(r.host, `tails.${ending}`, { ferretId: 'oak' })) as unknown as Reply;
    await r.host.stop();
    expect(shorted).toBe(true);
    // The retry reads the new row, but the loss of the old one is said and nothing is certified by that pass.
    expect(ids(r)).toContain('new');
    expect(ids(r)).not.toContain('old');
    expect(gapTexts(r)).toBeGreaterThan(gapsBefore);
    if (ending === 'fence') expect(answer.ok).toBe(false);
    else {
      expect(answer.value?.source).toBeUndefined();
      expect(answer.value?.unread).toBe(true);
    }
  });
}
