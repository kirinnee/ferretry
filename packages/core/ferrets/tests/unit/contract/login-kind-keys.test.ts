import { expect, test } from 'bun:test';
import { LoginKindKeySchema, Logins } from '../../../contract/index.ts';

test('a login kind is one of the named ones, the own sign-ins of Kiro and Antigravity among them', () => {
  for (const key of ['anthropic', 'openai', 'chatgpt', 'kiro', 'antigravity'])
    expect(LoginKindKeySchema.parse(key)).toBe(key);
  for (const other of ['', 'Kiro', 'kiro ', 'opencode'])
    expect(LoginKindKeySchema.safeParse(other).success).toBe(false);
});

test('a new key lets no further plugin fill one', () => {
  expect(Logins.takers).toEqual(['logins', 'chatgpt-signin']);
});
