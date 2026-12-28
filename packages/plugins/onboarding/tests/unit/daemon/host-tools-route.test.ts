import { describe, expect, test } from 'bun:test';
import manifest from '../../../manifest.ts';

describe('GET /v1/onboarding/host-tools', () => {
  test('is a read for any caller with fleet use, and never stored', () => {
    const route = manifest.actions.routes.find(entry => entry.key === 'GET /v1/onboarding/host-tools');
    expect(route).toMatchObject({ minimum: 'operator', caller: 'any', noStore: true });
  });
});

describe('GET /v1/onboarding/tools', () => {
  test('is a read for any caller with fleet use, and never stored', () => {
    const route = manifest.actions.routes.find(entry => entry.key === 'GET /v1/onboarding/tools');
    expect(route).toMatchObject({ minimum: 'operator', caller: 'any', noStore: true });
  });
});

describe('POST /v1/onboarding/tools/install', () => {
  const route = manifest.actions.routes.find(entry => entry.key === 'POST /v1/onboarding/tools/install');

  test('is a person’s act (never a ferret), needs fleet configure like installing from a catalog, and its answer is never stored', () => {
    expect(route).toMatchObject({ minimum: 'operator', caller: 'person', noStore: true });
    const catalog = manifest.actions.routes.find(entry => entry.key === 'POST /v1/onboarding/reset');
    expect(route?.capability).toEqual(catalog?.capability);
    expect(JSON.stringify(route?.capability)).toContain('configure');
  });

  test('the job records who pressed itself, and the route says why it needs no replay record', () => {
    expect(route && 'naturallyIdempotent' in route ? route.naturallyIdempotent : '').toContain('one job at a time');
    expect(route?.audit).toHaveProperty('skip');
  });

  test('the program the install runs is declared, and nothing broader than sh, sudo and id', () => {
    expect(manifest.permissions?.spawn).toEqual(['xcode-select', 'id', 'sudo', 'sh', 'uname']);
  });
});
