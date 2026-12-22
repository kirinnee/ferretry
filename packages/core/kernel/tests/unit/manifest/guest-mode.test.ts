import { expect, test } from 'bun:test';
import { SessionModeKeySchema } from '../../../contract/kernel.ts';
import { SESSION_MODE_KEYS } from '../../../host/session-modes.ts';
import { memberRoute } from '../../../manifest/index.ts';

test('guest is a declared session mode and a separate member route standing', () => {
  expect(SessionModeKeySchema.safeParse('guest').success).toBe(true);
  expect(SESSION_MODE_KEYS).toContain('guest');
  const route = memberRoute('GET /v1/shared/public/:registryId/manifest', {
    member: 'guest',
    registry: 'path',
    noStore: true,
    audit: { skip: 'a read' },
    guard: { none: 'no private text' },
  });
  expect(route.member).toBe('guest');
});
