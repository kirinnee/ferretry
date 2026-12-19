/** `GET /v1/health` says a daemon is a try build (for the app's red banner) and says nothing at all otherwise. */
import { describe, expect, test } from 'bun:test';
import { HealthSchema } from '../../../contract/kernel.ts';
import { type KernelHalfSources, kernelRoutes } from '../../../host/kernel-half.ts';

async function health(extra: Partial<KernelHalfSources>): Promise<Record<string, unknown>> {
  const routes = kernelRoutes({
    version: '5.0.0',
    buildTime: 1796446496,
    config: {},
    ...extra,
  } as unknown as KernelHalfSources);
  const response = await routes['GET /v1/health']({} as never);
  return JSON.parse(response.body) as Record<string, unknown>;
}

describe('health and the try build', () => {
  test('an ordinary daemon has no tryInstance field at all', async () => {
    const answer = await health({});
    expect('tryInstance' in answer).toBe(false);
    expect(HealthSchema.safeParse(answer).success).toBe(true);
  });

  test('a try build says which pull request it is', async () => {
    const answer = await health({ tryPullRequest: 3100 });
    expect(answer.tryInstance).toBe(3100);
    expect(HealthSchema.safeParse(answer).success).toBe(true);
  });

  test('the field is a positive whole number, nothing else', () => {
    const base = { protocol: 1, version: '5.0.0' };
    for (const bad of [0, -1, 1.5, '12', true])
      expect(HealthSchema.safeParse({ ...base, tryInstance: bad }).success).toBe(false);
  });
});

describe('health and the test-instance kind (the app skips passkeys per machine from it)', () => {
  test('an ordinary daemon has no testInstance field at all', async () => {
    const answer = await health({});
    expect('testInstance' in answer).toBe(false);
  });

  test('a try or preview build says which kind it is', async () => {
    for (const kind of ['try', 'preview'] as const) {
      const answer = await health({ testInstance: kind });
      expect(answer.testInstance).toBe(kind);
      expect(HealthSchema.safeParse(answer).success).toBe(true);
    }
  });

  test('the field is one of the two kinds, nothing else', () => {
    const base = { protocol: 1, version: '5.0.0' };
    for (const bad of ['', 'real', true, 1])
      expect(HealthSchema.safeParse({ ...base, testInstance: bad }).success).toBe(false);
  });
});
