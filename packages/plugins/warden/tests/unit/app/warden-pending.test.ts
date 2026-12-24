import { describe, expect, it } from 'bun:test';
import { readWardenPending } from '../../../app/lib/warden-pending.ts';

const answering = (answer: () => unknown) => ({
  call: (async (route: string, options?: unknown) => {
    seen.push({ route, options });
    return answer();
  }) as never,
});
const seen: { route: string; options: unknown }[] = [];

describe('readWardenPending', () => {
  it('should say true when warden.yaml is among the waiting files, reading quietly', async () => {
    // Arrange
    seen.length = 0;
    const client = answering(() => ({ pending: [{ path: 'voice.yaml' }, { path: 'warden.yaml', changes: ['x'] }] }));

    // Act
    const pending = await readWardenPending(client);

    // Assert
    expect(pending).toBe(true);
    expect(seen).toEqual([{ route: 'GET /v1/config/status', options: { quiet: true } }]);
  });

  it('should say false when only another file waits, or none', async () => {
    expect(await readWardenPending(answering(() => ({ pending: [{ path: 'voice.yaml' }] })))).toBe(false);
    expect(await readWardenPending(answering(() => ({ pending: [] })))).toBe(false);
  });

  it('should say null, never false, when the answer is refused or broken', async () => {
    expect(
      await readWardenPending(
        answering(() => {
          throw new Error('step-up needed');
        }),
      ),
    ).toBeNull();
    expect(await readWardenPending(answering(() => ({ nothing: 1 })))).toBeNull();
    expect(await readWardenPending(answering(() => 'not json'))).toBeNull();
  });
});
