import { describe, expect, it } from 'bun:test';
import { LookupRequests } from '../../../daemon/worker/adapters/lookup-requests.ts';

interface Stub {
  url(): string;
  resourceType(): string;
  redirectedFrom(): Stub | null;
}
const request = (url: string, resourceType = 'fetch', redirectedFrom: Stub | null = null): Stub => ({
  url: () => url,
  resourceType: () => resourceType,
  redirectedFrom: () => redirectedFrom,
});

describe('which requests are the icon reader’s own', () => {
  const PAGE = {};
  const ICON = 'https://site.test/favicon.ico';

  it('claims the first script request for exactly the expected address, once, and answers the same every time after', () => {
    const lookups = new LookupRequests();
    lookups.expect(PAGE, ICON);
    const ours = request(ICON);
    expect(lookups.claims(PAGE, ours)).toBe(true);
    expect(lookups.claims(PAGE, ours)).toBe(true);
    // The page asking for the same address again is its own request and is recorded.
    expect(lookups.claims(PAGE, request(ICON))).toBe(false);
  });

  it('never claims a request before the expectation, after it lapses, for another address, another kind or another page', () => {
    const lookups = new LookupRequests();
    expect(lookups.claims(PAGE, request(ICON))).toBe(false);
    lookups.expect(PAGE, ICON);
    expect(lookups.claims(PAGE, request('https://site.test/app.js'))).toBe(false);
    expect(lookups.claims(PAGE, request(ICON, 'document'))).toBe(false);
    expect(lookups.claims(PAGE, request(ICON, 'image'))).toBe(false);
    expect(lookups.claims({}, request(ICON))).toBe(false);
    lookups.done(PAGE);
    expect(lookups.claims(PAGE, request(ICON))).toBe(false);
  });

  it('claims every redirect of its own request, and no redirect of a request that was not its own', () => {
    const lookups = new LookupRequests();
    lookups.expect(PAGE, ICON);
    const first = request(ICON);
    const second = request('https://cdn.test/i.png', 'fetch', first);
    const third = request('https://cdn.test/j.png', 'fetch', second);
    expect(lookups.claims(PAGE, first)).toBe(true);
    expect(lookups.claims(PAGE, third)).toBe(false);
    expect(lookups.claims(PAGE, second)).toBe(true);
    expect(lookups.claims(PAGE, third)).toBe(true);
    const theirs = request('https://site.test/a');
    expect(lookups.claims(PAGE, request('https://cdn.test/b', 'fetch', theirs))).toBe(false);
  });
});
