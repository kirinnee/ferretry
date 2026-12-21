/**
 * WHICH prompt a harness wait's ask is for: the stamp Conversation writes into its raise key and the Warden compares, so an ask is
 * tied to the dialog a ferret is parked on and not just to the ferret. One rule, spelled in the Asks contract.
 */
import { expect, test } from 'bun:test';
import { harnessPromptKindOfKey, harnessPromptStamp, harnessPromptStampOfKey } from '../../contract/v2/index.ts';

const hash = 'd'.repeat(40);

test('the stamp is the same for the same prompt id, another for another, and sixteen hex characters', () => {
  expect(harnessPromptStamp('aaaaaaaaaaaaaaaa')).toMatch(/^[0-9a-f]{16}$/u);
  expect(harnessPromptStamp('aaaaaaaaaaaaaaaa')).toBe(harnessPromptStamp('aaaaaaaaaaaaaaaa'));
  expect(harnessPromptStamp('bbbbbbbbbbbbbbbb')).not.toBe(harnessPromptStamp('aaaaaaaaaaaaaaaa'));
});

test('a Conversation key carries the stamp of its prompt, for every card kind, and still reads as the same kind of wait', () => {
  const stamp = harnessPromptStamp('toolu_01abc');
  for (const kind of ['permission', 'dialog', 'prompt'] as const)
    expect(harnessPromptStampOfKey(`conversation.prompt:p:${kind}:${stamp}:${hash}`)).toBe(stamp);
  expect(harnessPromptKindOfKey(`conversation.prompt:p:dialog:${stamp}:${hash}`)).toBe('dialog');
  expect(harnessPromptKindOfKey(`conversation.prompt:p:permission:${stamp}:${hash}`)).toBe('permission');
});

test('a key with no stamp, or not Conversation’s, or nothing at all, has none', () => {
  expect(harnessPromptStampOfKey(`conversation.prompt:p:dialog:${hash}`)).toBeUndefined();
  expect(harnessPromptStampOfKey('f.ada.warden-dialog:abc123')).toBeUndefined();
  expect(harnessPromptStampOfKey(null)).toBeUndefined();
  expect(harnessPromptStampOfKey(undefined)).toBeUndefined();
});
