import { describe, it } from 'bun:test';
import should from 'should';
import {
  SIGN_OUT_SITES,
  signOutBlockPatterns,
  signOutRefusal,
  signOutSiteOf,
} from '../../../daemon/pages/sign-out-urls.ts';

/** DevTools' URL pattern: `*` is the only wildcard, and the whole address must match. */
const matches = (pattern: string, address: string): boolean =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/gu, '\\$&').replace(/\*/gu, '.*')}$`, 'u').test(address);

describe('the known sign-out addresses a ferret page refuses', () => {
  for (const entry of SIGN_OUT_SITES)
    for (const path of entry.paths) {
      const address = `https://${entry.host}${path}`;

      it(`should refuse ${address} as ${entry.site}'s sign-out, however it is spelled`, () => {
        should(signOutSiteOf(address)).equal(entry.site);
        should(signOutSiteOf(`${address}/`)).equal(entry.site);
        should(signOutSiteOf(`${address}?next=%2Fhome`)).equal(entry.site);
        should(signOutSiteOf(`${address.replace('https:', 'http:')}#bye`)).equal(entry.site);
        should(signOutSiteOf(address.toUpperCase().replace('HTTPS:', 'https:'))).equal(entry.site);
      });

      it(`should hand the browser a block pattern that matches ${address}`, () => {
        const patterns = signOutBlockPatterns();
        for (const each of [address, `${address}/`, `${address}?next=1`])
          should(patterns.some(pattern => matches(pattern, each))).equal(true);
      });
    }

  it('should let every other address through: another path, another host, a prefix, a non-web address', () => {
    for (const address of [
      'https://github.com/',
      'https://github.com/logout-help',
      'https://github.com/kirinnee/logout',
      'https://gist.github.com/logout',
      'https://evil.example/logout',
      'https://github.com.evil.example/logout',
      'file:///logout',
      'not an address',
      '',
    ]) {
      should(signOutSiteOf(address)).equal(undefined);
    }
    should(signOutBlockPatterns().some(pattern => matches(pattern, 'https://github.com/logout-help'))).equal(false);
  });

  it('should refuse with a sentence that names the site and the rule, and nothing the page said', () => {
    should(signOutRefusal('GitHub')).containEql('signs out of GitHub').and.containEql('ferrets may not sign out');
  });
});
