import { describe, expect, it } from 'bun:test';
import { PermissionRequestSchema } from '../../../contract/index.ts';

/** The plugin's own wire copy: `selected` was always optional; `blockedBy` is new, one known reason, and refused when unknown. */
const ORDINARY = {
  id: '0123456789abcdef',
  harness: 'claude-code',
  tool: 'Bash',
  action: 'run',
  what: 'git status',
  question: 'Do you want to proceed?',
  options: [
    { number: 1, label: 'Yes', kind: 'allow' },
    { number: 2, label: 'No', kind: 'deny' },
  ],
};

describe('a question blocked by text in the box, on the plugin wire', () => {
  it('is read, with or without a cursor', () => {
    expect(PermissionRequestSchema.safeParse({ ...ORDINARY, blockedBy: 'text-in-box' }).success).toBe(true);
    expect(PermissionRequestSchema.safeParse({ ...ORDINARY, selected: 2, blockedBy: 'text-in-box' }).success).toBe(
      true,
    );
  });

  it('an ordinary request carries no reason, and an unknown reason is refused', () => {
    const ordinary = PermissionRequestSchema.safeParse(ORDINARY);
    expect(ordinary.success && ordinary.data.blockedBy).toBeUndefined();
    expect(PermissionRequestSchema.safeParse({ ...ORDINARY, blockedBy: 'a-later-reason' }).success).toBe(false);
  });
});
