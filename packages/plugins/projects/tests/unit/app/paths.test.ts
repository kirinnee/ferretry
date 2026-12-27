import { describe, expect, test } from 'bun:test';
import { ferretPath } from '../../../app/lib/paths.ts';

describe('the ferret addresses Projects links to', () => {
  test('a ferret opens at its chat, the one ferret route that exists', () => {
    expect(ferretPath('workstation', 'f-1')).toBe('/d/workstation/ferrets/f-1/chat');
    expect(ferretPath('a/b', 'a b')).toBe('/d/a%2Fb/ferrets/a%20b/chat');
  });
});
