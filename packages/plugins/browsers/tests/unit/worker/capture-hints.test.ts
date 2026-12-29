import { describe, expect, it } from 'bun:test';
import { SECRET_FIELDS, hiddenKind } from '../../../daemon/worker/capture/hints.ts';
import { secretAttribute } from '../../../daemon/worker/capture/inserted-blocks.ts';

describe('which fields are hidden', () => {
  it('goes by what the page says they are for', () => {
    for (const hint of ['current-password', 'new-password', 'one-time-code'])
      expect(hiddenKind('text', `section-a ${hint.toUpperCase()}`)).toBe('secret');
    for (const hint of ['cc-number', 'cc-csc']) expect(hiddenKind('tel', `billing ${hint}`)).toBe('card');
    expect(hiddenKind('tel', 'billing CC-Exp')).toBe('date');
    expect(hiddenKind('PASSWORD', 'cc-csc')).toBe('secret');
    for (const [type, autocomplete] of [
      [undefined, undefined],
      [null, null],
      ['text', 'cc-name'],
      ['tel', 'one-time-code-2 name'],
    ])
      expect(hiddenKind(type, autocomplete)).toBeUndefined();
  });

  it('is one list of the secret ones for the search, the scan and what a page puts in, and a card field is none of them', () => {
    for (const hint of ['current-password', 'new-password', 'one-time-code']) {
      expect(SECRET_FIELDS).toContain(`[autocomplete~="${hint}" i]`);
      expect(secretAttribute('autoComplete', hint)).toBe(true);
      expect(secretAttribute('name', hint)).toBe(false);
    }
    expect(SECRET_FIELDS).not.toContain('cc-');
    expect(secretAttribute('autocomplete', 'cc-number')).toBe(false);
    expect(SECRET_FIELDS).toContain('[type="password" i]');
    expect(secretAttribute('type', 'Password')).toBe(true);
    expect(secretAttribute('type', 'cc-number')).toBe(false);
  });
});
