import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

describe('the webhook is the pulls plugin’s ONE public door route', () => {
  test('the manifest loads (the kernel refuses a public route from a plugin off its allow-list at declaration)', () => {
    expect(manifest.id).toBe('pulls');
  });

  test('exactly one route is public, and it is POST /hooks/github', () => {
    const open = (manifest.actions?.routes ?? []).filter(route => route.door === 'public');
    expect(open.map(route => `${route.method} ${route.path}`)).toEqual(['POST /hooks/github']);
  });

  test('the public route claims no capability, no grants and no privilege', () => {
    const route = (manifest.actions?.routes ?? []).find(each => each.door === 'public');
    expect(route?.minimum).toBe('none');
    expect(route?.capability).toBeUndefined();
    expect(route?.privilegedOnly).toBeUndefined();
  });
});
