import { describe, expect, it } from 'bun:test';
import type { BrowserActionResult, BrowserStatus } from '../../../contract/wire/browser.ts';
import { ferretAnswer, ferretStatus, withoutFavicon } from '../../../daemon/pages/agent-view.ts';

const ICON = 'data:image/png;base64,iVBORw0KGgo=';
const page = (id: string) => ({
  id,
  url: `https://example.test/${id}`,
  title: id,
  favicon: ICON,
  faviconWhy: 'none' as const,
});
const status = (): BrowserStatus =>
  ({
    state: 'running',
    url: 'https://example.test/p1',
    title: 'p1',
    activePageId: 'p1',
    pageState: 'ready',
    canGoBack: false,
    canGoForward: false,
    pages: [page('p1'), page('p2')],
  }) as unknown as BrowserStatus;

describe('a tab icon is for the person’s tab strip only', () => {
  it('is removed from a page, and only the icon', () => {
    expect(withoutFavicon(page('p1'))).toEqual({ id: 'p1', url: 'https://example.test/p1', title: 'p1' } as never);
  });

  it('never reaches a ferret in a status, whether the page in view is its own or a person’s', () => {
    const own = ferretStatus(status(), new Set(['p1']));
    expect(JSON.stringify(own)).not.toContain('base64');
    expect(own.pages.map(item => item.id)).toEqual(['p1']);
    const persons = ferretStatus(status(), new Set(['p2']));
    expect(JSON.stringify(persons)).not.toContain('base64');
    expect(persons.pages.map(item => item.id)).toEqual(['p2']);
  });

  it('never reaches a ferret in an act’s answer, in its status or in its own page list', () => {
    const answer = { status: status(), result: { pages: [page('p1'), page('p2')] } } as unknown as BrowserActionResult;
    const seen = ferretAnswer(answer, new Set(['p1', 'p2']));
    expect(JSON.stringify(seen)).not.toContain('base64');
    expect(JSON.stringify(seen)).not.toContain('faviconWhy');
  });
});
