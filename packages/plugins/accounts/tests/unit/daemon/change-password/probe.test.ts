import { describe, it } from 'bun:test';
import should from 'should';
import { wellKnownProbe } from '../../../../daemon/adapters/change-password/probe.ts';

/** The W3C well-known rule: the address must end in a page AND an address that must not exist must answer 404. */
type Answer = { status: number; location?: string };
const site = (routes: Record<string, Answer>, calls: string[] = []) =>
  wellKnownProbe(async url => {
    calls.push(url);
    const at = new URL(url);
    const hit = routes[at.pathname] ?? { status: 404 };
    return { status: hit.status, headers: new Headers(hit.location === undefined ? {} : { location: hit.location }) };
  });
const MISSING = '/.well-known/resource-that-should-not-exist-whose-status-code-should-not-be-200';

describe('the site change page', () => {
  it('should be the page the well-known address ends at, when a made-up address is 404', async () => {
    const probe = site({
      '/.well-known/change-password': { status: 302, location: '/settings/password' },
      '/settings/password': { status: 200 },
    });
    should(await probe('github.com')).equal('https://github.com/settings/password');
  });

  it('should not believe a site that answers 200 to everything', async () => {
    const probe = site({ [MISSING]: { status: 200 }, '/.well-known/change-password': { status: 200 } });
    should(await probe('github.com')).be.undefined();
  });

  it('should find nothing when the well-known address is not there', async () => {
    should(await site({})('github.com')).be.undefined();
  });

  it('should not follow a redirect to another host or away from https', async () => {
    const elsewhere = site({ '/.well-known/change-password': { status: 302, location: 'https://evil.com/x' } });
    should(await elsewhere('github.com')).be.undefined();
    const plain = site({ '/.well-known/change-password': { status: 302, location: 'http://github.com/x' } });
    should(await plain('github.com')).be.undefined();
  });

  it('should stop after a few hops, and treat a failing network as not found', async () => {
    const loop = site({ '/.well-known/change-password': { status: 302, location: '/.well-known/change-password' } });
    should(await loop('github.com')).be.undefined();
    const down = wellKnownProbe(async () => Promise.reject(new Error('offline')));
    should(await down('github.com')).be.undefined();
  });

  it('should fetch nothing for a host that is not a dotted site name', async () => {
    const calls: string[] = [];
    const probe = site({}, calls);
    should(await probe('127.0.0.1')).be.undefined();
    should(await probe('localhost')).be.undefined();
    should(calls).eql([]);
  });
});

describe('a redirect that is not an address', () => {
  it('should treat an unreadable Location as not found', async () => {
    const bad = site({ '/.well-known/change-password': { status: 302, location: 'https://[' } });
    should(await bad('github.com')).be.undefined();
  });
});
