import { describe, it } from 'bun:test';
import should from 'should';
import { sameSite } from '../../../daemon/tools/same-site.ts';

/** The same site, by the shape of the name alone: a sign-in may land on another page of its own site, never on a stranger's. */

describe('the same site', () => {
  it('should read login.example.com and app.example.com as one site, and example.com as itself', () => {
    should(sameSite('https://login.example.com', 'https://app.example.com')).equal(true);
    should(sameSite('https://example.com', 'https://example.com')).equal(true);
    should(sameSite('https://example.com', 'https://www.example.com')).equal(true);
  });

  it("should not read a name that only starts with the site's as the site", () => {
    should(sameSite('https://example.com', 'https://example.com.other.net')).equal(false);
    should(sameSite('https://login.example.com', 'https://example.com.evil.example.net')).equal(false);
    should(sameSite('https://example.com', 'https://notexample.com')).equal(false);
  });

  it('should keep three parts where the ending has two (co.uk, com.au)', () => {
    should(sameSite('https://login.example.co.uk', 'https://app.example.co.uk')).equal(true);
    should(sameSite('https://example.co.uk', 'https://other.co.uk')).equal(false);
    should(sameSite('https://a.example.com.au', 'https://b.other.com.au')).equal(false);
    should(sameSite('https://a.example.com.au', 'https://b.example.com.au')).equal(true);
  });

  it('should keep the part before a shared ending (pages.dev, github.io): two strangers are two sites', () => {
    should(sameSite('https://a.pages.dev', 'https://b.pages.dev')).equal(false);
    should(sameSite('https://x.a.pages.dev', 'https://y.a.pages.dev')).equal(true);
    should(sameSite('https://alice.github.io', 'https://bob.github.io')).equal(false);
    should(sameSite('https://a.vercel.app', 'https://b.vercel.app')).equal(false);
    should(sameSite('https://a.myshopify.com', 'https://b.myshopify.com')).equal(false);
    should(sameSite('https://one-abc-uc.a.run.app', 'https://two-abc-uc.a.run.app')).equal(false);
    should(sameSite('https://www.one-abc-uc.a.run.app', 'https://api.one-abc-uc.a.run.app')).equal(true);
  });

  it('should read a numeric address, localhost and a name without a dot as only the very same address', () => {
    should(sameSite('https://10.0.0.1', 'https://10.0.0.1')).equal(true);
    should(sameSite('https://10.0.0.1', 'https://10.0.0.2')).equal(false);
    should(sameSite('http://localhost:3000', 'http://localhost:3000')).equal(true);
    should(sameSite('http://localhost:3000', 'http://localhost:4000')).equal(false);
    should(sameSite('http://localhost:3000', 'http://127.0.0.1:3000')).equal(false);
    should(sameSite('https://intranet', 'https://intranet')).equal(true);
    should(sameSite('https://intranet', 'https://wiki.intranet')).equal(false);
  });

  it('should refuse http away from this machine, and another scheme or port', () => {
    should(sameSite('http://login.example.com', 'http://app.example.com')).equal(false);
    should(sameSite('https://login.example.com', 'http://app.example.com')).equal(false);
    should(sameSite('https://login.example.com', 'https://app.example.com:8443')).equal(false);
    should(sameSite('not an address', 'https://example.com')).equal(false);
  });
});
