import { describe, expect, test } from 'bun:test';
import { MemberPasskeysDocumentSchema } from '../../../daemon/adapters/member-passkey-store.ts';
import { MemberUnlocksDocumentSchema } from '../../../daemon/adapters/member-unlocks.ts';

describe('the member documents (member-passkeys.json, member-unlocks.json)', () => {
  test('an empty list is a document, an unknown key or another version is refused', () => {
    const passkeys = { schemaVersion: 1, passkeys: [] };
    expect(MemberPasskeysDocumentSchema.safeParse(passkeys).success).toBe(true);
    expect(MemberPasskeysDocumentSchema.safeParse({ ...passkeys, extra: 1 }).success).toBe(false);
    expect(MemberPasskeysDocumentSchema.safeParse({ ...passkeys, schemaVersion: 2 }).success).toBe(false);
    const unlocks = { schemaVersion: 1, daemonId: 'd', unlocks: [] };
    expect(MemberUnlocksDocumentSchema.safeParse(unlocks).success).toBe(true);
    expect(MemberUnlocksDocumentSchema.safeParse({ ...unlocks, extra: 1 }).success).toBe(false);
  });
});
