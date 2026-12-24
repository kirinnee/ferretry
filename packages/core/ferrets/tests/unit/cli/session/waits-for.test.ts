import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ClientSessionApi } from '../../../../cli/lib/client.ts';
import { renderFerret } from '../../../../cli/lib/session/display.ts';
import { LEAD_HOLD_MS, SessionStatusController, waitsForOf } from '../../../../cli/lib/session/status-controller.ts';
import { capturedPresenter } from './controller-doubles.ts';
import { sessionView } from './session-fixtures.ts';

const NOW = Date.parse('2026-01-01T12:00:00.000Z');
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const parked = (turnStateAt?: string) => ({
  turnState: 'needs-input',
  ...(turnStateAt === undefined ? {} : { turnStateAt }),
});

describe('whom an idle ferret parked on a question waits for', () => {
  const view = { state: 'idle', stateAt: ago(10_000) };
  test('the owner, for an ordinary ferret or a helper whose lead is gone or stopped, or after five minutes', () => {
    expect(waitsForOf(view, parked(ago(5_000)), undefined, NOW)).toBe('you');
    expect(waitsForOf(view, parked(ago(5_000)), { state: 'stopped' }, NOW)).toBe('you');
    expect(waitsForOf(view, parked(ago(LEAD_HOLD_MS)), { state: 'working' }, NOW)).toBe('you');
  });

  test('its lead, for a helper whose lead is live, for its first five minutes; the stamp of the state when the prompt has none', () => {
    expect(waitsForOf(view, parked(ago(5_000)), { state: 'working' }, NOW)).toBe('its lead');
    expect(waitsForOf(view, parked(), { state: 'idle' }, NOW)).toBe('its lead');
  });

  test('nobody when the ferret is not idle or its turn does not wait on input, or nothing could be read', () => {
    expect(waitsForOf({ state: 'working', stateAt: ago(1) }, parked(), undefined, NOW)).toBeUndefined();
    expect(waitsForOf(view, { turnState: 'your-turn' }, undefined, NOW)).toBeUndefined();
    expect(waitsForOf(view, undefined, undefined, NOW)).toBeUndefined();
    expect(waitsForOf(view, parked(ago(5_000)), { state: 'working' }, undefined)).toBe('you');
  });
});

describe('fy status over a parked ferret', () => {
  const run = async (api: object, id = 'fern', clock: { nowMs(): number } | undefined = { nowMs: () => NOW }) => {
    const { io, presenter } = capturedPresenter();
    await new SessionStatusController(api as never, presenter, clock).execute(id);
    return io.out.join('\n');
  };

  test('says it waits for you, in a line beside its state, and does not read a prompt for a ferret that is not idle', async () => {
    const reads: string[] = [];
    const prompt = async (id: string) => {
      reads.push(id);
      return parked();
    };
    const idle = sessionView({ id: 'fern', state: 'idle' });
    expect(await run({ get: async () => idle, prompt })).toContain('waiting for you: a question stands');
    expect(reads).toEqual(['fern']);
    reads.length = 0;
    expect(await run({ get: async () => sessionView({ id: 'fern', state: 'working' }), prompt })).not.toContain(
      'a question stands',
    );
    expect(reads).toEqual([]);
    // A daemon that cannot say, or no reader at all, adds nothing.
    expect(await run({ get: async () => idle, prompt: async () => undefined })).not.toContain('a question stands');
    expect(await run({ get: async () => idle })).not.toContain('a question stands');
  });

  test('says it waits for its lead when the helper has a live lead, and for you when the lead cannot be read', async () => {
    const helper = sessionView({ id: 'fern', state: 'idle', parent: 'lead' });
    const gets: string[] = [];
    const api = (lead: () => Promise<unknown>) => ({
      get: async (id: string) => {
        gets.push(id);
        return id === 'fern' ? helper : await lead();
      },
      prompt: async () => parked(ago(5_000)),
    });
    expect(await run(api(async () => sessionView({ id: 'lead', state: 'working' })))).toContain(
      'waiting for its lead: a question stands',
    );
    expect(gets).toEqual(['fern', 'lead']);
    expect(
      await run(
        api(async () => {
          throw new Error('gone');
        }),
      ),
    ).toContain('waiting for you: a question stands');
  });

  test('with no clock to count the five minutes by, a helper waits for you and its lead is not even read', async () => {
    const gets: string[] = [];
    const api = {
      get: async (id: string) => {
        gets.push(id);
        return sessionView({ id, state: 'idle', parent: id === 'fern' ? 'lead' : undefined });
      },
      prompt: async () => parked(),
    };
    expect(await run(api, 'fern', undefined)).toContain('waiting for you: a question stands');
    expect(gets).toEqual(['fern']);
  });

  test('the block names the question under the state line', () => {
    const lines = renderFerret(sessionView({ state: 'idle' }), undefined, undefined, undefined, 'its lead');
    expect(lines.findIndex(line => line.includes('waiting for its lead'))).toBe(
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
      answering(() => ({ turnState: 'needs-input', turnStateAt: ago(1), more: 1 }), calls),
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
