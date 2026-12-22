import { afterEach, describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { join } from 'node:path';
import { type HarnessTranscriptBytes, HarnessTranscriptReplaced } from '@ferretry/core-ferrets/contract';
import { registerReader } from '../../../daemon/reader/index.ts';
import { handleOf, mkdtemp, rename, rm, writeFile } from '../../support/disk-files.ts';

/**
 * The context read of a transcript over a REAL file and a real descriptor (the unit twin, `unit/reader/context-events.test.ts`,
 * reads an in-memory one): a page of numbers and short masked names, resumed from its end, and every way the file can fail to
 * answer — replaced, shortened, unreadable, absent — said as its own refusal. Records are invented, shaped like Claude's own.
 */

const SECRET = 'hunter2';
const mask = (text: string): string => text.replaceAll(SECRET, '[redacted]');
const stamp = (n: number): string => new Date(Date.UTC(2026, 1, 1) + n * 1_000).toISOString();

const lines = (): string =>
  `${[
    JSON.stringify({
      type: 'user',
      uuid: 'u-1',
      timestamp: stamp(1),
      sessionId: 's1',
      message: { role: 'user', content: 'run the deploy' },
    }),
    JSON.stringify({
      type: 'assistant',
      uuid: 'a-2',
      timestamp: stamp(2),
      sessionId: 's1',
      message: {
        id: 'm-1',
        role: 'assistant',
        model: 'claude-sonnet-5-5',
        content: [{ type: 'tool_use', id: 't-1', name: 'Bash', input: { command: `deploy --token ${SECRET}` } }],
        usage: {
          input_tokens: 12,
          output_tokens: 340,
          cache_read_input_tokens: 40_000,
          cache_creation_input_tokens: 0,
        },
      },
    }),
    JSON.stringify({
      type: 'user',
      uuid: 'r-3',
      timestamp: stamp(3),
      sessionId: 's1',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't-1', content: `ok ${SECRET}` }] },
    }),
  ].join('\n')}\n`;

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true })));
});

type Mode =
  | 'real'
  | 'replaced-mid-read'
  | 'rewritten-mid-read'
  | 'rewritten-after-validation'
  | 'append-during-prefix'
  | 'append-after-parse'
  | 'finish-record-after-parse'
  | 'rewritten-during-tail-read'
  | 'appended-during-tail-read'
  | 'broken-read'
  | 'short-read';

async function world(mode: Mode = 'real', spendFromOffset?: number, format?: 'codex') {
  const folder = await mkdtemp('context-events-real-');
  folders.push(folder);
  const path = join(folder, 'session.jsonl');
  // `armed` counts the stats of one page in `statCalls`; the record is finished on the call numbered `finishAt`.
  const state = {
    present: false,
    armed: false,
    statCalls: 0,
    finishAt: 0,
    rest: '',
    held: undefined as HarnessTranscriptBytes | undefined,
  };
  const open = async (): Promise<HarnessTranscriptBytes | undefined> => {
    if (!state.present) return undefined;
    const handle = handleOf(path);
    if (handle === undefined) return undefined;
    const named = format === undefined ? handle : { ...handle, format };
    const trusted = spendFromOffset === undefined ? named : { ...named, spendFromOffset };
    if (mode === 'real') return trusted;
    // One held descriptor for the whole run: a fresh object per call reads as a replaced handle and triggers a retry.
    if (mode === 'finish-record-after-parse' && state.held !== undefined) return state.held;
    let parsed = false;
    let validations = 0;
    let stats = 0;
    let appended = false;
    const wrapped: HarnessTranscriptBytes = {
      ...trusted,
      stat: async () => {
        if (mode === 'finish-record-after-parse' && state.armed && ++state.statCalls === state.finishAt) {
          const { appendFile } = await import('node:fs/promises');
          await appendFile(path, state.rest);
        }
        const stat = await trusted.stat();
        stats++;
        if (
          !appended &&
          ((mode === 'append-during-prefix' && stats === 2) ||
            (mode === 'append-after-parse' && parsed && ++validations === 2))
        ) {
          appended = true;
          const { appendFile } = await import('node:fs/promises');
          await appendFile(path, lines().replaceAll('m-1', 'm-2'));
        }
        if (mode === 'rewritten-after-validation' && parsed && ++validations === 3) {
          const { utimes } = await import('node:fs/promises');
          await writeFile(path, lines().replace('40000', '50000'));
          await utimes(path, 2, 2);
        }
        return stat;
      },
      read: async (offset, length) => {
        if (mode === 'rewritten-after-validation' || mode.startsWith('append-')) {
          const bytes = await trusted.read(offset, length);
          parsed = true;
          return bytes;
        }
        if (mode === 'finish-record-after-parse') return await trusted.read(offset, length);
        if (mode === 'rewritten-during-tail-read') {
          const bytes = await trusted.read(offset, length);
          if (state.armed && !appended) {
            appended = true;
            const { utimes } = await import('node:fs/promises');
            await writeFile(path, lines().replace('40000', '50000'));
            await utimes(path, 2, 2);
          }
          return bytes;
        }
        if (mode === 'appended-during-tail-read') {
          const bytes = await trusted.read(offset, length);
          if (state.armed && !appended) {
            appended = true;
            const { appendFile } = await import('node:fs/promises');
            await appendFile(path, lines().replaceAll('m-1', 'm-2'));
          }
          return bytes;
        }
        if (mode === 'rewritten-mid-read') {
          const bytes = await trusted.read(offset, length);
          const { utimes } = await import('node:fs/promises');
          await writeFile(path, lines().replace('40000', '50000'));
          await utimes(path, 2, 2);
          return bytes;
        }
        if (mode === 'short-read') return new Uint8Array();
        throw mode === 'replaced-mid-read' ? new HarnessTranscriptReplaced() : new Error('the disk failed');
      },
    };
    if (mode === 'finish-record-after-parse') state.held = wrapped;
    return wrapped;
  };
  const { contextEvents } = registerReader({
    bytes: open,
    transcripts: async () => undefined,
    exists: async () => true,
    codec: {
      tag: async input => new Uint8Array(createHmac('sha256', 'k').update(input).digest()),
      matches: async () => true,
    },
    redactor: {
      redact: async text => mask(text),
      batch: async work => await work({ text: async value => mask(value), data: async value => value }),
    },
    now: () => 0,
  });
  return {
    path,
    contextEvents,
    state,
    put: async (text: string) => {
      state.present = true;
      await writeFile(path, text);
    },
  };
}

const refusal = async (promise: Promise<unknown>) =>
  await promise.then(
    () => undefined,
    (error: unknown) => error as { failure: string },
  );

describe('the context events of a real transcript file', () => {
  test('a Codex transcript is read with the Codex parser, so its events are Codex’s own', async () => {
    const subject = await world('real', undefined, 'codex');
    await subject.put(
      await Bun.file(new URL('../../fixtures/transcript/codex-rollouts/codex-0.156.1.jsonl', import.meta.url)).text(),
    );
    const page = await subject.contextEvents.page('lead');
    expect(page.events.length).toBeGreaterThan(0);
    expect(page.events.some(event => event.kind === 'turn')).toBe(true);
  });

  for (const mode of ['append-during-prefix', 'append-after-parse'] as const) {
    test(`${mode}: a live append preserves the parsed revision and resumes without repeating events`, async () => {
      // Arrange / Act: the real descriptor grows between the reader's revision checks.
      const subject = await world(mode);
      await subject.put(lines());
      const first = await subject.contextEvents.page('lead');
      const next = await subject.contextEvents.page('lead', {
        from: first.end,
        file: first.file,
        checkpoint: first.checkpoint,
      });
      const tail = await subject.contextEvents.page('lead', {
        from: next.end,
        file: next.file,
        checkpoint: next.checkpoint,
      });
      // Assert: both named requests appear once, and the cursor reaches the grown file's end.
      const requests = [...first.events, ...next.events].filter(event => event.kind === 'usage');
      expect(requests).toHaveLength(2);
      expect(new Set(requests.map(event => event.messageId)).size).toBe(2);
      expect(next.from).toBe(first.end);
      expect(tail).toMatchObject({ events: [], from: next.end, end: next.end, size: next.end });
    });
  }
  test('a rewrite after post-parse validation cannot stamp old events with a new revision', async () => {
    // Arrange: return the validated stat, then rewrite before any new checkpoint could be read.
    const subject = await world('rewritten-after-validation');
    await subject.put(lines());
    const first = await subject.contextEvents.page('lead');
    expect(first.events.find(event => event.kind === 'usage')).toMatchObject({ cacheRead: 40_000 });
    // Act / Assert: the old answer cannot validate against the rewritten bytes.
    expect(
      await refusal(
        subject.contextEvents.page('lead', {
          from: first.end,
          file: first.file,
          checkpoint: first.checkpoint,
        }),
      ),
    ).toMatchObject({ failure: 'log_cursor_stale' });
    expect((await subject.contextEvents.page('lead')).events.find(event => event.kind === 'usage')).toMatchObject({
      cacheRead: 50_000,
    });
  });
  test('an append the last answer observed cannot hide a later same-size rewrite of an earlier counter', async () => {
    // Arrange: a page parses S0 bytes while the real file grows to S1; the counter sits outside the 4 KiB tail window.
    const { utimes } = await import('node:fs/promises');
    const padding = `${JSON.stringify({ type: 'user', timestamp: stamp(4), message: { role: 'user', content: 'padding'.repeat(2000) } })}\n`;
    const subject = await world('append-after-parse');
    await subject.put(lines() + padding);
    await utimes(subject.path, 1, 1);
    const first = await subject.contextEvents.page('lead');
    expect(first.size).toBeGreaterThan(first.end);
    const options = { from: first.end, file: first.file, checkpoint: first.checkpoint };
    // Act: after the page returned, only the counter changes (same width); the size stays the one the page reported.
    const { readFile } = await import('node:fs/promises');
    const grown = await readFile(subject.path, 'utf8');
    expect(Buffer.byteLength(grown)).toBe(first.size);
    await writeFile(subject.path, grown.replace('40000', '50000'));
    await utimes(subject.path, 2, 2);
    // Assert: the checkpoint no longer validates, so the consumer must rebuild from the start.
    expect(await refusal(subject.contextEvents.page('lead', options))).toMatchObject({ failure: 'log_cursor_stale' });
    expect(await refusal(subject.contextEvents.page('lead', { ...options, validateOnly: true }))).toMatchObject({
      failure: 'log_cursor_stale',
    });
    expect((await subject.contextEvents.page('lead')).events.find(event => event.kind === 'usage')).toMatchObject({
      cacheRead: 50_000,
    });
  });
  test('a same-size rewrite while the resume checkpoint reads its own tail is stale', async () => {
    // Arrange: the first page is clean; the file is rewritten (same size, new mtime) during the next page's tail read.
    const subject = await world('rewritten-during-tail-read');
    await subject.put(lines());
    const first = await subject.contextEvents.page('lead');
    subject.state.armed = true;
    // Act / Assert: the checkpoint's own revision check sees the changed mtime and refuses the resume.
    expect(
      await refusal(
        subject.contextEvents.page('lead', { from: first.end, file: first.file, checkpoint: first.checkpoint }),
      ),
    ).toMatchObject({ failure: 'log_cursor_stale' });
  });
  test('a validation-only read keeps the newest size and mtime it saw when the file grows during its tail read', async () => {
    // Arrange: a clean first page, then the file grows (real append) while the validation reads its own tail.
    const { stat } = await import('node:fs/promises');
    const subject = await world('appended-during-tail-read');
    await subject.put(lines());
    const first = await subject.contextEvents.page('lead');
    subject.state.armed = true;
    // Act
    const probe = await subject.contextEvents.page('lead', {
      from: first.end,
      file: first.file,
      checkpoint: first.checkpoint,
      validateOnly: true,
    });
    // Assert: the answer names the grown size and its checkpoint carries the SAME final stat, never the older pair.
    const final = await stat(subject.path);
    expect(final.size).toBeGreaterThan(first.size);
    const observed = JSON.parse(probe.checkpoint as string) as number[];
    expect(probe).toMatchObject({ end: first.end, size: final.size });
    expect(observed.slice(4)).toEqual([final.size, final.mtimeMs]);
  });
  test('a warm read that moved nothing answers the size it validated while its unfinished record is completed', async () => {
    // Arrange: the file ends inside a record. A dry warm page counts its stats; the record is then finished just before the last.
    const record = `${JSON.stringify({ type: 'user', uuid: 'u-9', timestamp: stamp(9), sessionId: 's1', message: { role: 'user', content: 'later' } })}\n`;
    const warmPage = async (finishAt: number) => {
      const subject = await world('finish-record-after-parse');
      subject.state.rest = record.slice(10);
      subject.state.finishAt = finishAt;
      await subject.put(lines() + record.slice(0, 10));
      const first = await subject.contextEvents.page('lead');
      subject.state.armed = true;
      const warm = await subject.contextEvents.page('lead', {
        from: first.end,
        file: first.file,
        checkpoint: first.checkpoint,
      });
      return { subject, first, warm };
    };
    const dry = await warmPage(0);
    const last = dry.subject.state.statCalls;
    expect(dry.warm).toMatchObject({ end: dry.first.end, size: dry.first.size });
    // Act: the unfinished record is completed just before the very last stat of the warm page.
    const { subject, first, warm } = await warmPage(last);
    // Assert: nothing moved, so the answer is the size validated before the read — no false "incomplete record" pause.
    expect(first.size).toBe(first.end + 10);
    expect(warm).toMatchObject({ from: first.end, end: first.end, size: first.size });
    const next = await subject.contextEvents.page('lead', {
      from: warm.end,
      file: warm.file,
      checkpoint: warm.checkpoint,
    });
    expect(next.events).toHaveLength(1);
    expect(next.end).toBe(first.end + record.length);
  });
  for (const boundary of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, 1_000_000]) {
    test(`refuses an invalid trusted spend boundary (${String(boundary)})`, async () => {
      const w = await world('real', boundary);
      await w.put(lines());
      expect(await refusal(w.contextEvents.page('lead'))).toMatchObject({ failure: 'transcript_unreadable' });
    });
  }
  for (const mode of ['broken-read', 'replaced-mid-read'] as const) {
    test(`a resumed prefix checkpoint reports ${mode} without returning figures`, async () => {
      const w = await world(mode);
      await w.put(lines());
      expect(await refusal(w.contextEvents.page('lead', { from: 1 }))).toMatchObject({
        failure: mode === 'broken-read' ? 'transcript_unreadable' : 'log_cursor_stale',
      });
    });
  }
  test('a short prefix read is stale instead of a reusable checkpoint', async () => {
    const w = await world('short-read');
    await w.put(lines());
    expect(await refusal(w.contextEvents.page('lead', { from: 1 }))).toMatchObject({ failure: 'log_cursor_stale' });
  });
  test('are numbers and masked short names, and resume from the end of a page', async () => {
    const w = await world();
    await w.put(lines());
    const page = await w.contextEvents.page('lead');
    expect(page.events.map(event => event.kind)).toEqual(['message', 'tool-call', 'usage', 'tool-result']);
    expect(JSON.stringify(page)).not.toContain(SECRET);
    expect(JSON.stringify(page)).not.toContain('run the deploy');
    expect(page.end).toBe(page.size);

    const rest = await w.contextEvents.page('lead', { from: page.end, file: page.file, checkpoint: page.checkpoint });
    expect(rest).toMatchObject({ events: [], end: page.size });
  });

  test('discards a page rewritten through its real descriptor while it was being read', async () => {
    const w = await world('rewritten-mid-read');
    await w.put(lines());
    expect(await refusal(w.contextEvents.page('lead'))).toMatchObject({ failure: 'log_cursor_stale' });
  });

  test('refuses a same-inode rewrite with the same length and a longer replacement', async () => {
    const w = await world();
    const original = lines();
    await w.put(original);
    const first = await w.contextEvents.page('lead');
    expect(first.checkpoint).toEqual(expect.any(String));
    for (const suffix of ['', '\n']) {
      await w.put(original.replace('40000', '50000') + suffix);
      expect(
        await refusal(
          w.contextEvents.page('lead', {
            from: first.end,
            file: first.file,
            checkpoint: first.checkpoint,
          }),
        ),
      ).toMatchObject({ failure: 'log_cursor_stale' });
    }
    const reset = await w.contextEvents.page('lead');
    expect(reset.events.find(event => event.kind === 'usage')).toMatchObject({ cacheRead: 50_000 });
  });

  test('refuse a file replaced since the offsets were taken, and an offset past the end', async () => {
    const w = await world();
    await w.put(lines());
    const first = await w.contextEvents.page('lead');
    await rm(w.path);
    await rename(await Bun.write(`${w.path}.next`, lines()).then(() => `${w.path}.next`), w.path);

    expect(await refusal(w.contextEvents.page('lead', { from: first.end, file: first.file }))).toMatchObject({
      failure: 'log_cursor_stale',
    });
    expect(await refusal(w.contextEvents.page('lead', { from: first.size + 100 }))).toMatchObject({
      failure: 'log_cursor_stale',
    });
  });

  test('say a file replaced under the read is stale, a failing disk is unreadable and no file is no transcript', async () => {
    const replaced = await world('replaced-mid-read');
    await replaced.put(lines());
    expect(await refusal(replaced.contextEvents.page('lead'))).toMatchObject({ failure: 'log_cursor_stale' });

    const broken = await world('broken-read');
    await broken.put(lines());
    expect(await refusal(broken.contextEvents.page('lead'))).toMatchObject({ failure: 'transcript_unreadable' });

    const none = await world();
    expect(await refusal(none.contextEvents.page('lead'))).toMatchObject({ failure: 'no_transcript' });
  });
});

test('validation-only warm checks catch an early same-size edit while the last 4 KiB stay unchanged', async () => {
  // Arrange
  const { utimes } = await import('node:fs/promises');
  const subject = await world();
  const text =
    lines() +
    JSON.stringify({ type: 'user', timestamp: stamp(4), message: { role: 'user', content: 'padding'.repeat(2000) } }) +
    '\n';
  await subject.put(text);
  await utimes(subject.path, 1, 1);
  const first = await subject.contextEvents.page('lead');
  // Act / Assert: warm budget/backoff checks validate without parsing another page.
  const options = { from: first.end, file: first.file, checkpoint: first.checkpoint, validateOnly: true };
  expect(await subject.contextEvents.page('lead', options)).toMatchObject({ end: first.end, events: [] });
  for (const checkpoint of ['not-json', '[]'])
    expect(await refusal(subject.contextEvents.page('lead', { ...options, checkpoint }))).toMatchObject({
      failure: 'log_cursor_stale',
    });
  await subject.put(text.replace('"output_tokens":340', '"output_tokens":341'));
  await utimes(subject.path, 2, 2);
  expect(await refusal(subject.contextEvents.page('lead', options))).toMatchObject({ failure: 'log_cursor_stale' });
  const actual = await subject.contextEvents.page('lead');
  expect(actual.events.find(event => event.kind === 'usage')).toMatchObject({ output: 341 });
});
