/**
 * CORE-4c-3: the Codex rollout reader masks every text through the scope's sliced `textAsync`, and `follow` reads only
 * what a rollout GREW by. Real disk, the kernel's own fenced roots, the stand-in scope of `../support/rollouts-world.ts`.
 * (The main-thread gap budgets are in `../perf/rollouts-masking-gap.test.ts`.)
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { appendFile, truncate, writeFile } from 'node:fs/promises';
import type { TranscriptEntry } from '@ferretry/core-ferrets/contract';
import { cleanup, F1, followed, header, line, MASK, said, SECRET, world } from '../support/rollouts-world.ts';

afterEach(cleanup);

describe('CORE-4c-3: Codex masks through textAsync, with the same answer as the sync text', () => {
  test('transcript read, usage-free tail and conversation text equal the sync scope’s, with the secret planted', async () => {
    const withAsync = await world({ async: true });
    const withoutAsync = await world({ async: false });
    const body = (w: Awaited<ReturnType<typeof world>>) =>
      `${header('native-a', w.agent('f1'))}${said(`my ${SECRET} here`)}${line('event_msg', { type: 'task_started' })}${line('event_msg', { type: 'error', message: `bad ${SECRET} first line\nsecond` })}`;
    for (const w of [withAsync, withoutAsync]) {
      await w.rollouts.launched(w.specOf('f1'));
      await writeFile(w.file, body(w));
    }

    const read = await withAsync.rollouts.transcript.read(F1);
    const old = await withoutAsync.rollouts.transcript.read(F1);
    const tail = await withAsync.rollouts.tail(F1, 10);
    const oldTail = await withoutAsync.rollouts.tail(F1, 10);

    expect(JSON.stringify(read)).not.toContain(SECRET);
    expect(read.map(entry => entry.text)).toContain(`my ${MASK} here`);
    // Only the temp folder of each world differs (the source path in `data`); the entries are otherwise the same.
    const strip = (entries: readonly TranscriptEntry[], w: Awaited<ReturnType<typeof world>>) =>
      JSON.parse(JSON.stringify(entries).replaceAll(w.agent('f1'), '<home>'));
    expect(strip(read, withAsync)).toEqual(strip(old, withoutAsync));
    expect(JSON.stringify(tail)).not.toContain(SECRET);
    expect(tail).toEqual(oldTail);
    expect(withAsync.gauge.sliced).toBeGreaterThan(0);
    expect(withoutAsync.gauge.sliced).toBe(0);
  });
});

describe('CORE-4c-3: follow reads only what the rollout grew by', () => {
  test('a poll of an idle 6 MiB rollout reads far less than the file, and an appended record is yielded with the id a read gives it', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    const filler = said('z'.repeat(1024 * 1024));
    await writeFile(w.file, header('native-a', w.agent('f1')) + filler.repeat(6));
    const controller = new AbortController();
    const follow = followed(w.rollouts, controller);
    await follow.until(6);

    const before = w.counted.bytes;
    await Bun.sleep(60);
    const idle = w.counted.bytes - before;
    await appendFile(w.file, said(`new ${SECRET}`));
    await follow.until(7);
    controller.abort();
    await follow.done;

    console.log(`codex follow idle: ${idle} bytes read in 60 ms over a 6 MiB rollout`);
    // Each poll proves the rollout again (a 32 KiB head and a 256 KiB tail window), and never re-reads the 6 MiB.
    expect(idle).toBeLessThan(2 * 1024 * 1024);
    expect(follow.seen[6]?.text).toBe(`new ${MASK}`);
    const whole = await w.rollouts.transcript.read(F1);
    expect(follow.seen.map(entry => entry.id)).toEqual(whole.map(entry => entry.id));
    expect(follow.seen).toEqual([...whole]);
  }, 60_000);

  test('a line cut across two polls is joined, never masked in halves (a secret across the read boundary)', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    await writeFile(w.file, `${header('native-a', w.agent('f1'))}${said('first')}`);
    const controller = new AbortController();
    const follow = followed(w.rollouts, controller);
    await follow.until(1);

    const second = said(`before ${SECRET} after`);
    const cut = second.indexOf(SECRET) + 20;
    await appendFile(w.file, second.slice(0, cut));
    await Bun.sleep(40); // several polls see the half line and read nothing of it
    expect(follow.seen).toHaveLength(1);
    await appendFile(w.file, second.slice(cut));
    await follow.until(2);
    controller.abort();
    await follow.done;

    expect(follow.seen[1]?.text).toBe(`before ${MASK} after`);
    expect(JSON.stringify(follow.seen)).not.toContain(SECRET.slice(0, 20));
    expect(JSON.stringify(follow.seen)).not.toContain(SECRET.slice(20));
    expect(follow.seen).toEqual([...(await w.rollouts.transcript.read(F1))]);
  });

  test('a rollout cut shorter than what was read starts again from its first byte, with a sentence', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    await writeFile(w.file, `${header('native-a', w.agent('f1'))}${said('one')}${said('two')}${said('three')}`);
    const controller = new AbortController();
    const follow = followed(w.rollouts, controller);
    await follow.until(3);

    await truncate(w.file, 0);
    await writeFile(w.file, `${header('native-a', w.agent('f1'))}${said('again')}`);
    await follow.until(5);
    controller.abort();
    await follow.done;

    expect(follow.seen.slice(0, 3).map(entry => entry.text)).toEqual(['one', 'two', 'three']);
    expect(follow.seen[3]).toMatchObject({ role: 'system' });
    expect(follow.seen[3]?.text).toContain('starts again from the beginning');
    expect(follow.seen[4]?.text).toBe('again');
  });

  test('a rollout over 16 MiB is said to be too long once and followed no further, reading none of it', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    await writeFile(w.file, header('native-a', w.agent('f1')) + said('q'.repeat(17 * 1024 * 1024)));
    const controller = new AbortController();
    const follow = followed(w.rollouts, controller);
    await follow.until(1);
    const before = w.counted.bytes;
    await Bun.sleep(40);
    controller.abort();
    await follow.done;

    expect(follow.seen).toHaveLength(1);
    expect(follow.seen[0]?.text).toContain('over 16 MiB');
    expect(w.counted.bytes - before).toBeLessThan(1024 * 1024);
  }, 60_000);
});

describe('CORE-4c-3: Codex never asks the sync text for a large string', () => {
  test('a tail with a 480 KiB failure message and a read of an 8 MiB message go through textAsync only', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    await writeFile(
      w.file,
      `${header('native-a', w.agent('f1'))}${line('event_msg', { type: 'error', message: `${SECRET} ${'x'.repeat(480 * 1024)}` })}${said(`${SECRET} ${'y'.repeat(8 * 1024 * 1024)}`)}`,
    );

    await w.rollouts.tail(F1, 5);
    await w.rollouts.transcript.read(F1);

    expect(w.gauge.big).toBe(0);
    expect(w.gauge.sliced).toBeGreaterThan(0);
  }, 60_000);
});
