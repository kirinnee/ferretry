import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * DORA against a REAL daemon: a task made with the real `fy` by a ferret, its wish read by the owner and refused to a ferret.
 * It proves that the plugin is there from the first start and finds its Board, Asks and Usage; what the figures
 * mean is held by the plugin's own units.
 */

setDefaultTimeout(120_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'f1', mode: 'interactive' }], {}, { workOn: true });
});
afterAll(async () => await daemon?.dispose());

describe('the wish of a real task', () => {
  it('is on by itself, answers the owner with a clock that adds up, and refuses a ferret', async () => {
    const made = await daemon.fy('f1', [
      'task',
      'new',
      '--kind',
      'feature',
      '--title',
      'Paint the garden door',
      '--ask',
      'a green door please',
      '--ask-source',
      'session:f1',
    ]);
    expect(made.code, made.err).toBe(0);
    const id = /&([A-Z]\d+)/u.exec(made.out)?.[1] ?? '';
    const answer = await daemon.call('GET', `/v1/dora/tasks/${id}`);
    expect(answer.status, answer.text).toBe(200);
    const wish = JSON.parse(answer.text) as {
      wallMs: number;
      parts: readonly { ms: number }[];
      notes: readonly string[];
    };
    expect(wish.notes.join(' ')).not.toContain('Usage is off');
    expect(wish).toMatchObject({ task: id, end: { kind: 'open' }, cameBack: 0 });
    expect(wish.parts.reduce((sum, { ms }) => sum + ms, 0)).toBe(wish.wallMs);
    const ferret = await daemon.call('GET', `/v1/dora/tasks/${id}`, undefined, {
      authorization: `Bearer ${daemon.tokenOf('f1')}`,
    });
    expect(ferret.status, ferret.text).toBe(403);
    expect((await daemon.call('GET', '/v1/dora/tasks/F999')).status).toBe(404);
  });
});
