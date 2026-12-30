import { expect, test } from 'bun:test';
import { LoginKindKeySchema, Logins } from '../../../contract/index.ts';

test('a login kind is one of the named ones, the own sign-ins of Kiro and Antigravity among them', () => {
  for (const key of ['anthropic', 'openai', 'chatgpt', 'kiro', 'antigravity'] as const)
    expect(LoginKindKeySchema.parse(key)).toBe(key);
  for (const other of ['', 'Kiro', 'kiro ', 'opencode'])
    expect(LoginKindKeySchema.safeParse(other).success).toBe(false);
});

test('only these plugins may fill a login kind', () => {
  expect(Logins.takers).toEqual(['logins', 'chatgpt-signin', 'kiro', 'antigravity']);
});
