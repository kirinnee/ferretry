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
      status: 'idle',
      glyph: 'browser',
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

  describe('its icon is the page’s own, or says why it is a globe', () => {
    const ICON = 'data:image/png;base64,iVBORw0KGgo=';
    test('carries the icon the daemon read, with no note', () => {
      expect(browserPageInstance(page({ favicon: ICON }), null)).toMatchObject({ favicon: ICON });
      expect(browserPageInstance(page({ favicon: ICON }), null).iconNote).toBeUndefined();
    });
    test('names the daemon’s reason, one sentence each, when there is no icon', () => {
      const note = (faviconWhy: 'none' | 'too-large' | 'unsupported' | 'unavailable') =>
        browserPageInstance(page({ faviconWhy }), null).iconNote;
      expect(note('none')).toBe('no page icon (the page names none)');
      expect(note('too-large')).toBe('page icon not shown: over 8 KiB');
      expect(note('unsupported')).toContain('not a PNG, ICO, JPEG or WebP');
      expect(note('unavailable')).toBe('page icon could not be read');
    });
    test('says nothing while the first look is still running', () => {
      const idle = browserPageInstance(page(), null);
      expect(idle.favicon).toBeUndefined();
      expect(idle.iconNote).toBeUndefined();
    });
  });

  describe('its status is what the panel really reads', () => {
    test('a ferret driving it is working', () => {
      expect(browserPageInstance(page(), { name: 'Kit' }).status).toBe('working');
    });
    test('a challenge on the page, or a question the ferret asked, needs the person', () => {
      const challenged = page({ challenge: { provider: 'cloudflare' } as never });
      expect(browserPageInstance(challenged, null).status).toBe('needs-you');
      expect(browserPageInstance(page(), { name: 'Kit' }, false, { asking: true }).status).toBe('needs-you');
    });
    test('a page that failed to load is an error, ahead of everything else', () => {
      const challenged = page({ challenge: { provider: 'cloudflare' } as never });
      expect(browserPageInstance(challenged, { name: 'Kit' }, false, { failed: true }).status).toBe('error');
    });
    test('a quiet page is idle', () => {
      expect(browserPageInstance(page(), null).status).toBe('idle');
    });
  });
});

describe('a page a ferret opened that nobody has looked at', () => {
  const opened = page({ openedBy: { by: 'agent', sessionId: 'S1' }, ownerName: 'Kit' });

  test('says new until it is looked at, and names who opened it', () => {
    expect(browserPageInstance(opened, null, false, { fresh: true })).toMatchObject({ status: 'new', opener: 'Kit' });
    expect(browserPageInstance(opened, null, false, { fresh: false }).status).toBe('idle');
  });

  test('a question for the person, or a failed load, still outranks it', () => {
    expect(browserPageInstance(opened, null, false, { fresh: true, asking: true }).status).toBe('needs-you');
    expect(browserPageInstance(opened, null, false, { fresh: true, failed: true }).status).toBe('error');
  });
});
