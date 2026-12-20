import { expect, test } from 'bun:test';
import { MailboxConfigFile } from '../../contract/config.ts';

test('Tail sends default on; either switch value is neutral and malformed values are rejected', () => {
  expect(MailboxConfigFile.schema.parse(undefined)).toEqual({ sendThroughTail: true });
  expect(MailboxConfigFile.schema.parse({})).toEqual({ sendThroughTail: true });
  for (const sendThroughTail of [false, true]) {
    const parsed = MailboxConfigFile.schema.parse({ sendThroughTail });
    expect(parsed.sendThroughTail).toBe(sendThroughTail);
    expect(MailboxConfigFile.loosens?.(parsed, parsed)).toEqual([]);
  }
  expect(MailboxConfigFile.schema.safeParse({ sendThroughTail: 'yes' }).success).toBe(false);
  expect(MailboxConfigFile.schema.safeParse({ sendThroughTail: true, unknown: true }).success).toBe(false);
});
