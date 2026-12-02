import { expect, test } from 'bun:test';
import { PermissionRequestSchema } from '../../../contract/index.ts';

/** A permission card for an agent this build has no family for: its own harness key is a valid one. */
test('a permission request names whatever harness the ferret runs', () => {
  const request = {
    id: '0123456789abcdef',
    harness: 'fake-acp',
    tool: 'Run ls',
    action: 'run',
    question: 'Allow Run ls?',
    options: [
      { number: 1, label: 'Allow once', kind: 'allow' },
      { number: 2, label: 'Reject once', kind: 'deny' },
    ],
    selected: 1,
  };
  expect(PermissionRequestSchema.safeParse(request).success).toBe(true);
  expect(PermissionRequestSchema.safeParse({ ...request, harness: 'Not A Key' }).success).toBe(false);
});
