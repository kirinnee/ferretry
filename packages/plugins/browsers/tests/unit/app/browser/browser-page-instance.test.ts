import { describe, expect, test } from 'bun:test';
import type { BrowserPageSummary } from '../../../../contract/wire/browser.ts';
import { browserPageInstance } from '../../../../app/lib/browser-page-instance.ts';

const page = (extra: Partial<BrowserPageSummary> = {}): BrowserPageSummary => ({
  id: 'PAGE1',
  url: 'https://example.test/a',
  title: 'Title A',
  ...extra,
});

describe('browserPageInstance', () => {
  test('a page the person opened is theirs: opener You, not in use', () => {
    expect(browserPageInstance(page({ name: 'app', openedBy: { by: 'human', deviceId: 'D1' } }), null)).toEqual({
      id: 'PAGE1',
      label: 'app',
      opener: 'You',
      state: 'running',
      inUse: false,
    });
  });

  test('a page a ferret opened names it and is in use even while the ferret is idle', () => {
    const opened = page({ openedBy: { by: 'agent', sessionId: 'S1' }, ownerName: 'Kit' });
    expect(browserPageInstance(opened, null)).toMatchObject({ opener: 'Kit', inUse: true });
    expect(browserPageInstance(page({ openedBy: { by: 'agent', sessionId: 'S1' } }), null).opener).toBe('A ferret');
  });

  test('a page a ferret is driving is in use, and ownerSessionId alone says nothing', () => {
    expect(browserPageInstance(page(), { name: 'Kit' })).toMatchObject({ inUse: true });
    const plain = browserPageInstance(page({ ownerSessionId: 'S1', ownerName: 'Kit' }), null);
    expect(plain.inUse).toBe(false);
    expect('opener' in plain).toBe(false);
  });

  test('a page that closed elsewhere is an ended tab and is never in use', () => {
    const gone = page({ openedBy: { by: 'agent', sessionId: 'S1' }, ownerName: 'Kit' });
    expect(browserPageInstance(gone, { name: 'Kit' }, true)).toMatchObject({ state: 'ended', inUse: false });
  });
});
