import { describe, expect, it } from 'bun:test';
import { PermissionRequestSchema } from '../../../../daemon/lib/protocol/permission.ts';

/**
 * A question the message box holds back (`blockedBy: 'text-in-box'`) is the ONE request that may carry no cursor: the harness draws
 * none while the box has the focus. Every other request still needs the row its cursor is on, and a reason this build does not know
 * is refused (an older page reads it as no card, the same as for any field it has not heard of).
 */
const ORDINARY = {
  id: '0123456789abcdef',
  harness: 'claude',
  tool: 'Bash',
  action: 'run',
  what: 'git status',
  question: 'Do you want to proceed?',
  options: [
    { number: 1, label: 'Yes', kind: 'allow' },
    { number: 2, label: 'No', kind: 'deny' },
  ],
};

describe('a question blocked by text in the box', () => {
  it('is read with no cursor', () => {
    const read = PermissionRequestSchema.safeParse({ ...ORDINARY, blockedBy: 'text-in-box' });
    expect(read.success).toBe(true);
    expect(read.success && read.data.blockedBy).toBe('text-in-box');
  });

  it('is read with a cursor too', () => {
    expect(PermissionRequestSchema.safeParse({ ...ORDINARY, selected: 2, blockedBy: 'text-in-box' }).success).toBe(
      true,
    );
  });

  it('an ordinary request still needs its cursor', () => {
    expect(PermissionRequestSchema.safeParse(ORDINARY).success).toBe(false);
    expect(PermissionRequestSchema.safeParse({ ...ORDINARY, selected: 1 }).success).toBe(true);
    expect(PermissionRequestSchema.safeParse({ ...ORDINARY, selected: 3 }).success).toBe(false);
  });

  it('a reason this build does not know is refused', () => {
    expect(PermissionRequestSchema.safeParse({ ...ORDINARY, selected: 1, blockedBy: 'a-later-reason' }).success).toBe(
      false,
    );
  });
});
