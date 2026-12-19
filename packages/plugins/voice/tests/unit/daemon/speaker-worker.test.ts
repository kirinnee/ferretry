import { describe, expect, test } from 'bun:test';

/** The speaker worker's own answers that need no native library: the `--check` probe, and refusals that carry no audio. */
async function ask(message: unknown): Promise<unknown> {
  const worker = new Worker(new URL('../../../daemon/worker/speaker.worker.ts', import.meta.url));
  try {
    return await new Promise<unknown>(resolve => {
      worker.onmessage = event => resolve(event.data);
      worker.postMessage(message);
    });
  } finally {
    worker.terminate();
  }
}

describe('the speaker worker', () => {
  test('answers the --check probe without loading anything', async () => {
    expect(await ask({ probe: true })).toEqual({ probe: true, ok: true });
  });

  test('an embed before a load is refused with one fixed sentence (never audio)', async () => {
    expect(await ask({ id: 7, kind: 'embed', samples: new Float32Array(16_000) })).toEqual({
      id: 7,
      ok: false,
      sentence: 'The speaker model could not embed.',
    });
  });

  test('a load of a library that is not there says so, once, in a sentence', async () => {
    const answer = (await ask({
      id: 8,
      kind: 'load',
      addon: '/nonexistent/sherpa-onnx.node',
      threads: 1,
      model: { path: '/nonexistent/titanet', bytes: 1, sha256: '0'.repeat(64) },
    })) as { id: number; ok: boolean; sentence: string };
    expect(answer).toMatchObject({ id: 8, ok: false });
    expect(answer.sentence).toStartWith('The speaker model could not load: ');
  });
});
