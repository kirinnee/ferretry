import { describe, expect, it } from 'bun:test';
import type { ChildHandle } from '@ferretry/kernel/contract';
import { refusalOf } from '../../../daemon/pages/routes.ts';
import { BrowserWorkerClient } from '../../../daemon/worker/client.ts';
import { parseWorkerLine } from '../../../daemon/worker/protocol.ts';
import {
  WORKER_REFUSALS,
  type WorkerRefusal,
  WorkerRefused,
  workerFailure,
  workerRefusalOf,
} from '../../../daemon/worker/refusals.ts';
import { wallClock } from '../../support/wall-clock.ts';

/** FAKE material only. */
const PAGE_WORDS = 'your one-time code is 481 516';
const words = (error: unknown): string => (error as Error).message;
const NAMES = Object.keys(WORKER_REFUSALS) as WorkerRefusal[];

/** What a caller of the HTTP API is told when the worker answers a picture with this failure: the record goes through the real client. */
async function told(failure: object): Promise<unknown> {
  let speak!: ReadableStreamDefaultController<Uint8Array>;
  let leave!: (code: number) => void;
  const say = (record: object) => speak.enqueue(new TextEncoder().encode(`${JSON.stringify(record)}\n`));
  const child = {
    pid: 4242,
    stdout: new ReadableStream<Uint8Array>({
      start: controller => {
        speak = controller;
      },
    }),
    stderr: new ReadableStream<Uint8Array>({ start: controller => controller.close() }),
    exited: new Promise<number>(resolve => {
      leave = resolve;
    }),
    write: (line: string) => {
      const { id, method } = JSON.parse(line) as { id: number; method: string };
      if (method === 'screenshot') say({ id, ok: false, ...failure });
      else say({ id, ok: true, result: {} });
    },
    kill: () => leave(0),
  } as unknown as ChildHandle;
  const connecting = BrowserWorkerClient.connect({
    start: () => child,
    endpoint: 'pipe',
    clock: wallClock(),
    shutdownTimeoutMs: 40,
  });
  say({ type: 'ready' });
  const client = await connecting;
  const error = refusalOf(
    await client.screenshot('p1').then(
      () => undefined,
      (caught: unknown) => caught,
    ),
  ) as { status: number; message: string; code: string };
  leave(0);
  return { status: error.status, message: error.message, code: error.code };
}

describe('why the worker shows nothing of a page', () => {
  it('reaches whoever asked as its own sentence, for every reason there is', async () => {
    for (const name of NAMES)
      expect(await told(workerFailure(new WorkerRefused(name), true, words))).toEqual({
        status: 502,
        message: WORKER_REFUSALS[name],
        code: 'upstream_failed',
      });
  });

  it('is still said when the page can not be checked afterwards either', async () => {
    expect(await told(workerFailure(new WorkerRefused('frame-unread'), false, words))).toMatchObject({
      message: WORKER_REFUSALS['frame-unread'],
    });
  });

  it('keeps what the browser said out, and tells that the page could not be checked', async () => {
    const failure = workerFailure(new Error(PAGE_WORDS), false, words);
    expect(JSON.stringify(failure)).not.toContain(PAGE_WORDS);
    expect(await told(failure)).toMatchObject({ message: WORKER_REFUSALS.unchecked });
    // The act itself failed too, and both are said.
    expect(WORKER_REFUSALS.unchecked).toStartWith('The browser could not do that, and this page could not be checked');
  });

  it('is the general sentence for any other failure, and for a reason this daemon does not know', async () => {
    const general = { status: 502, message: 'The browser could not do that.', code: 'upstream_failed' };
    expect(workerFailure(new Error(PAGE_WORDS), true, words)).toEqual({ error: PAGE_WORDS });
    expect(await told(workerFailure(new Error(PAGE_WORDS), true, words))).toEqual(general);
    for (const refusal of ['constructor', 'made-up', 7]) {
      expect(workerRefusalOf(refusal)).toBeUndefined();
      expect(await told({ error: PAGE_WORDS, refusal })).toEqual(general);
    }
  });

  it('takes the sentence from the name, never from the text beside it', () => {
    expect(parseWorkerLine(JSON.stringify({ id: 4, ok: false, error: PAGE_WORDS, refusal: 'uncovered' }))).toEqual({
      kind: 'failure',
      id: 4,
      message: WORKER_REFUSALS.uncovered,
      refusal: 'uncovered',
    });
  });
});
