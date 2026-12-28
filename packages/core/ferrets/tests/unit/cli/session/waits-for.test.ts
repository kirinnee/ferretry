import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ClientSessionApi } from '../../../../cli/lib/client.ts';
import { renderFerret } from '../../../../cli/lib/session/display.ts';
import { isParkedOnQuestion, SessionStatusController } from '../../../../cli/lib/session/status-controller.ts';
import { capturedPresenter } from './controller-doubles.ts';
import { sessionView } from './session-fixtures.ts';

describe('whether an idle ferret is parked on a question', () => {
  test('is yes for an idle ferret whose turn waits on input, a helper like any other', () => {
    expect(isParkedOnQuestion({ state: 'idle' }, { turnState: 'needs-input' })).toBe(true);
  });

  test('is no when the ferret is not idle, its turn does not wait on input, or nothing could be read', () => {
    expect(isParkedOnQuestion({ state: 'working' }, { turnState: 'needs-input' })).toBe(false);
    expect(isParkedOnQuestion({ state: 'idle' }, { turnState: 'your-turn' })).toBe(false);
    expect(isParkedOnQuestion({ state: 'idle' }, undefined)).toBe(false);
  });
});

describe('fy status over a parked ferret', () => {
  const run = async (api: object, id = 'fern') => {
    const { io, presenter } = capturedPresenter();
    await new SessionStatusController(api as never, presenter).execute(id);
    return io.out.join('\n');
  };

  test('says it waits for you, in a line beside its state, and does not read a prompt for a ferret that is not idle', async () => {
    const reads: string[] = [];
    const prompt = async (id: string) => {
      reads.push(id);
      return { turnState: 'needs-input' };
    };
    const idle = sessionView({ id: 'fern', state: 'idle' });
    expect(await run({ get: async () => idle, prompt })).toContain('waiting for you: a question stands');
    expect(reads).toEqual(['fern']);
    reads.length = 0;
    expect(await run({ get: async () => sessionView({ id: 'fern', state: 'working' }), prompt })).not.toContain(
      'a question stands',
    );
    expect(reads).toEqual([]);
    // A helper says the same: no lead can answer a permission or a dialog.
    expect(
      await run({ get: async () => sessionView({ id: 'fern', state: 'idle', parent: 'lead' }), prompt }),
    ).toContain('waiting for you: a question stands');
    // A daemon that cannot say, or no reader at all, adds nothing.
    expect(await run({ get: async () => idle, prompt: async () => undefined })).not.toContain('a question stands');
    expect(await run({ get: async () => idle })).not.toContain('a question stands');
  });

  test('the block names the question under the state line', () => {
    const lines = renderFerret(sessionView({ state: 'idle' }), undefined, undefined, undefined, true);
    expect(lines.findIndex(line => line.includes('waiting for you'))).toBe(
      lines.findIndex(line => line.includes('idle since')) + 1,
    );
    expect(renderFerret(sessionView({ state: 'idle' })).join('\n')).not.toContain('a question stands');
  });
});

describe('the client reading a ferret prompt', () => {
  const answering = (answer: () => unknown, calls: unknown[] = []): PluginClient => ({
    call: async <T>(key: string, init?: unknown): Promise<T> => {
      calls.push({ key, init });
      return (await answer()) as T;
    },
    subscribe: () => () => {},
  });

  test('asks the stored prompt route quietly for the one ferret', async () => {
    const calls: unknown[] = [];
    const api = new ClientSessionApi(
      answering(() => ({ turnState: 'needs-input', turnStateAt: '2026-01-01T00:00:00.000Z', more: 1 }), calls),
    );
    expect(await api.prompt('fern')).toMatchObject({ turnState: 'needs-input' });
    expect(calls).toEqual([
      { key: 'GET /v1/ferrets/:ferretId/prompt', init: { params: { ferretId: 'fern' }, quiet: true } },
    ]);
  });

  test('a refusal or an answer that is no object is no prompt', async () => {
    const api = new ClientSessionApi(
      answering(() => {
        throw Object.assign(new Error('forbidden'), { status: 403 });
      }),
    );
    expect(await api.prompt('fern')).toBeUndefined();
    expect(await new ClientSessionApi(answering(() => 'text')).prompt('fern')).toBeUndefined();
  });
});
