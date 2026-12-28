import { describe, expect, test } from 'bun:test';
import type { AutoPreviewAnswer } from '../../../../cli/lib/session/ports.ts';
import { StartSessionController } from '../../../../cli/lib/session/start-controller.ts';
import { capturedPresenter, RecordingApi } from './controller-doubles.ts';

/**
 * `fy new --auto` says what it would use BEFORE it starts anything. A daemon that cannot say (older, slow, off) gets one
 * line and the start goes on; nothing ready says so and starts nothing. Fake values only.
 */
class PreviewingApi extends RecordingApi {
  readonly asked: object[] = [];
  constructor(private readonly answer: () => Promise<AutoPreviewAnswer>) {
    super({});
  }
  async autoPreview(body: object): Promise<AutoPreviewAnswer> {
    this.asked.push(body);
    this.calls.push({ method: 'autoPreview', args: [body] });
    return await this.answer();
  }
}

const run = async (api: RecordingApi, extra: object = {}) => {
  const { io, presenter } = capturedPresenter();
  const done = new StartSessionController(api, presenter, { cwd: '/w' }, 'fy')
    .execute({ mode: 'auto', prompt: 'go', auto: true, ...extra })
    .then(
      () => undefined,
      (error: unknown) => error as Error,
    );
  return { io, failure: await done };
};

describe('the sentence before an --auto start', () => {
  test('is printed first, with the caller’s own model and effort, and then the start goes on', async () => {
    const api = new PreviewingApi(async () => ({ ready: true, sentence: 'Auto will use A, then B.' }));
    const { io, failure } = await run(api, { model: 'b', effort: 'low' });
    expect(failure).toBeUndefined();
    expect(api.asked).toEqual([{ model: 'b', effort: 'low' }]);
    expect(api.calls.map(call => call.method).slice(0, 2)).toEqual(['autoPreview', 'start']);
    expect(io.err[0]).toBe('Auto will use A, then B.');
  });

  test('a daemon that cannot say gets one line, and the start still goes on', async () => {
    const api = new PreviewingApi(async () => {
      throw new Error('404');
    });
    const { io, failure } = await run(api);
    expect(failure).toBeUndefined();
    expect(io.err[0]).toBe('Could not show beforehand what auto will use.');
    expect(api.calls.map(call => call.method)).toContain('start');
  });

  test('an answer that says it does not know is the same one line', async () => {
    const api = new PreviewingApi(async () => ({ ready: true, sentence: 'x', unknown: true }));
    const { io } = await run(api);
    expect(io.err[0]).toBe('Could not show beforehand what auto will use.');
    expect(api.calls.map(call => call.method)).toContain('start');
  });

  test('nothing ready is said, and the start is still asked: its refusal, not the preview, is the answer', async () => {
    const api = new PreviewingApi(async () => ({ ready: false, sentence: 'Auto finds no ready model.' }));
    const { io, failure } = await run(api);
    expect(failure).toBeUndefined();
    expect(io.err[0]).toBe('Auto finds no ready model.');
    expect(api.calls.map(call => call.method)).toContain('start');
  });

  test('a repeat with the same request id still reaches the start, so the ferret it already started answers', async () => {
    const api = new PreviewingApi(async () => ({ ready: false, sentence: 'Auto finds no ready model.' }));
    await run(api, { requestId: 'same-key' });
    const start = api.calls.find(call => call.method === 'start');
    expect(start?.args[1]).toBe('same-key');
  });

  test('a start without --auto asks nothing', async () => {
    const api = new PreviewingApi(async () => ({ ready: true, sentence: 'never shown' }));
    const { failure } = await run(api, { auto: false, agent: 'rt-a' });
    expect(failure).toBeUndefined();
    expect(api.asked).toEqual([]);
  });
});
