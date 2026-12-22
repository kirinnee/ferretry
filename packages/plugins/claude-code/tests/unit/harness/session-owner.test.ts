/**
 * A Claude conversation names its owner in `session-owner` records ({type, accountUuid, organizationUuid, sessionId}); a
 * conversation whose owner is not the signed-in account stops Claude Code at its "belongs to another account" screen.
 * These are the pure rules: who owns a conversation, and the copy that belongs to another account.
 */
import { describe, expect, test } from 'bun:test';
import { scratchFolderOf } from '../../../daemon/lib/harness/scratch-folder.ts';
import { ownedAs, ownerState } from '../../../daemon/lib/harness/session-owner.ts';

const ME = { accountUuid: 'acct-me', organizationUuid: 'org-me' };
const YOU = { accountUuid: 'acct-you', organizationUuid: 'org-you' };
const owner = (who: { accountUuid: string; organizationUuid: string }, sessionId = 'old') => ({
  type: 'session-owner',
  ...who,
  sessionId,
});
const turn = { type: 'user', uuid: 'u1', sessionId: 'old', message: { role: 'user', content: 'hi' } };

describe('ownerState', () => {
  test('a conversation with no owner record has nothing to align', () => {
    expect(ownerState([turn], ME)).toBe('none');
    expect(ownerState([turn], undefined)).toBe('none');
  });
  test('every owner record naming the target is the same account', () => {
    expect(ownerState([owner(ME), turn, owner(ME)], ME)).toBe('same');
  });
  test('any owner record naming another account (or another organization) is another account', () => {
    expect(ownerState([owner(ME), owner(YOU)], ME)).toBe('other');
    expect(ownerState([owner({ ...ME, organizationUuid: 'org-other' })], ME)).toBe('other');
  });
  test('owner records and no readable target is unknown, never a guess', () => {
    expect(ownerState([owner(ME)], undefined)).toBe('unknown');
  });
  test('an owner record that names no ids differs from any target', () => {
    expect(ownerState([{ type: 'session-owner', sessionId: 'old' }], ME)).toBe('other');
  });
});

describe('ownedAs', () => {
  test('a session-owner record is rewritten to the target account under the new id', () => {
    expect(ownedAs(owner(YOU), ME, 'old', 'new')).toEqual(owner(ME, 'new'));
  });
  test('another record is untouched except for the conversation id it carries', () => {
    expect(ownedAs(turn, ME, 'old', 'new')).toEqual({ ...turn, sessionId: 'new' });
    const other = { type: 'attachment', sessionId: 'someone-else', text: 'old' };
    expect(ownedAs(other, ME, 'old', 'new')).toEqual(other);
  });
  test('the argument is never changed', () => {
    const record = owner(YOU);
    ownedAs(record, ME, 'old', 'new');
    expect(record).toEqual(owner(YOU));
  });
  test('an owner record of another conversation keeps its id but still names the target', () => {
    expect(ownedAs(owner(YOU, 'elsewhere'), ME, 'old', 'new')).toEqual(owner(ME, 'elsewhere'));
  });
});

describe('ownedAs and the scratch folder', () => {
  test("a copied environment line is marked as copied, so the new conversation never reads the old one's scratch folder", () => {
    const env = {
      type: 'attachment',
      sessionId: 'old',
      attachment: {
        type: 'environment',
        snapshot: { scratchpadDirectory: '/tmp/claude-1000/s/111111111111/scratchpad' },
      },
    };
    expect(scratchFolderOf(JSON.stringify(env))).toBe('/tmp/claude-1000/s/111111111111/scratchpad');
    const copy = ownedAs(env, ME, 'old', 'new');
    expect(copy).toMatchObject({ sessionId: 'new', forkedFrom: { sessionId: 'old' } });
    expect(scratchFolderOf(JSON.stringify(copy))).toBeUndefined();
    expect(ownedAs(turn, ME, 'old', 'new')).not.toHaveProperty('forkedFrom');
  });
});
