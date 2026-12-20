import { describe, it } from 'bun:test';
import should from 'should';
import { linkStoreHosts } from '../../../daemon/lib/registry-links/store-origin.ts';

describe('the link-store network resolver answers the stores a link may reach', () => {
  it('answers the configured store, the directory origin and every remembered link origin', () => {
    const hosts = linkStoreHosts({
      configured: 'https://own.example.net/',
      directory: 'https://directory.example.org',
      remembered: ['https://old.example.com'],
    });
    should(hosts).containDeep(['own.example.net', 'directory.example.org', 'old.example.com']);
  });

  it('answers nothing for an unset store, an absent directory and no links', () => {
    should(linkStoreHosts({ configured: undefined, directory: undefined, remembered: [] })).eql([]);
  });

  it('refuses a plain http store that is not this computer', () => {
    const hosts = linkStoreHosts({ configured: 'http://evil.example.com', directory: undefined, remembered: [] });
    should(hosts).eql([]);
  });

  it('keeps the port of a loopback store, and answers no wildcard', () => {
    const hosts = linkStoreHosts({ configured: 'http://127.0.0.1:7481', directory: undefined, remembered: [] });
    should(hosts).eql(['127.0.0.1:7481']);
    should(hosts.some(host => host.includes('*'))).be.false();
  });
});
