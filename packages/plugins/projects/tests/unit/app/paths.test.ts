import { describe, expect, test } from 'bun:test';
import { ferretFilePath, ferretPath } from '../../../app/lib/paths.ts';

describe('the ferret addresses Projects links to', () => {
  test('a ferret opens at its chat, the one ferret route that exists', () => {
    expect(ferretPath('workstation', 'f-1')).toBe('/d/workstation/ferrets/f-1/chat');
    expect(ferretPath('a/b', 'a b')).toBe('/d/a%2Fb/ferrets/a%20b/chat');
  });

  test('a file link keeps the file in the query of the chat route, not of a bare /ferrets/<id>', () => {
    expect(ferretFilePath('workstation', 'f-1', 'src/entry.ts')).toBe(
      '/d/workstation/ferrets/f-1/chat?file=src%2Fentry.ts',
    );
  });
});
