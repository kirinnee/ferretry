import { describe, expect, test } from 'bun:test';
import manifest from '../../../manifest.ts';

describe('GET /v1/onboarding/host-tools', () => {
  test('is a read for any caller with fleet use, and never stored', () => {
    const route = manifest.actions.routes.find(entry => entry.key === 'GET /v1/onboarding/host-tools');
    expect(route).toMatchObject({ minimum: 'operator', caller: 'any', noStore: true });
  });
});
