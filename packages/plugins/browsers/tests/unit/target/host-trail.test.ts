import { describe, it } from 'bun:test';
import should from 'should';
import { identityOfPageId } from '../../../daemon/pages/page-id.ts';
import { HostTrail, type HostLandingReport, type HostTrailReport } from '../../../daemon/target/sign-in/host-trail.ts';
import { TypedIdentities } from '../../../daemon/target/sign-in/identities.ts';

/** WHICH PAGE IS ON WHICH HOST (W-124 U6): the report is keys, hosts and a time, never an address's path, query or fragment. */

const AT = '2026-11-27T09:00:00.000Z';
const build = () => {
  const told: HostTrailReport[] = [];
  return {
    told,
    trail: new HostTrail(
      report => told.push(report),
      () => AT,
    ),
  };
};

describe('the identity a page id names', () => {
  it('should read the prefix a non-default identity gives its ids, else the default identity', () => {
    should(identityOfPageId('work-pg-3')).equal('work');
    should(identityOfPageId('my-work-pg-a')).equal('my-work');
    should(identityOfPageId('pg-3')).equal('agent');
  });
});

describe('the host trail', () => {
  it('should tell a first sight as not moved, with only the host', () => {
    const { told, trail } = build();
    trail.landed('work-pg-1', 'https://site.localhost:7481/login?next=/a#frag', 'lifetime-1');
    should(told).eql([
      {
        page: 'work-pg-1',
        lifetime: 'lifetime-1',
        identity: 'work',
        host: 'site.localhost:7481',
        trail: ['site.localhost:7481'],
        moved: false,
        at: AT,
      },
    ]);
  });

  it('should tell site → provider → site as one trail that ends where it began', () => {
    const { told, trail } = build();
    trail.landed('work-pg-1', 'https://site.test/', 'lifetime-1');
    trail.landed('work-pg-1', 'https://idp.test/chooser?client=x', 'lifetime-1');
    trail.landed('work-pg-1', 'https://site.test/cb?code=SECRET-CODE', 'lifetime-1');
    should(told.at(-1)).eql({
      page: 'work-pg-1',
      lifetime: 'lifetime-1',
      identity: 'work',
      host: 'site.test',
      trail: ['site.test', 'idp.test', 'site.test'],
      moved: true,
      at: AT,
    });
  });

  it('should tell nothing when the page stayed on the same address, and a move when only the path changed', () => {
    const { told, trail } = build();
    trail.landed('pg-1', 'https://a.test/login', 'lifetime-1');
    trail.landed('pg-1', 'https://a.test/login?error=1', 'lifetime-1');
    should(told.length).equal(1);
    trail.landed('pg-1', 'https://a.test/home', 'lifetime-1');
    should(told.at(-1)).eql({
      page: 'pg-1',
      lifetime: 'lifetime-1',
      identity: 'agent',
      host: 'a.test',
      trail: ['a.test'],
      moved: true,
      at: AT,
    });
  });

  it('should keep each page its own and carry no address, query, fragment, code or title', () => {
    const { told, trail } = build();
    trail.landed('work-pg-1', 'https://a.test/x?token=SECRET-TOKEN#SECRET-FRAG', 'lifetime-1');
    trail.landed('home-pg-1', 'https://b.test/y', 'lifetime-1');
    should(told.map(report => report.identity)).eql(['work', 'home']);
    should(JSON.stringify(told)).not.containEql('SECRET');
    should(JSON.stringify(told)).not.containEql('/x');
    should(Object.keys(told[0] as object).sort()).eql(['at', 'host', 'identity', 'lifetime', 'moved', 'page', 'trail']);
  });

  it('should ignore an address that is not a web page', () => {
    const { told, trail } = build();
    trail.landed('work-pg-1', 'about:blank', 'lifetime-1');
    trail.landed('work-pg-1', undefined, 'lifetime-1');
    should(told).eql([]);
  });

  it('should forget a page that closed, and bound the hosts kept', () => {
    const { told, trail } = build();
    for (let n = 0; n < 12; n += 1) trail.landed('pg-1', `https://h${String(n)}.test/`, 'lifetime-1');
    should((told.at(-1) as HostLandingReport).trail.length).equal(8);
    trail.closed('pg-1');
    should(told.at(-1)).eql({ page: 'pg-1', lifetime: 'lifetime-1', identity: 'agent', closed: true, at: AT });
    trail.landed('pg-1', 'https://z.test/', 'lifetime-1');
    should((told.at(-1) as HostLandingReport).trail).eql(['z.test']);
  });
});

describe('TypedIdentities tells the trail, and changes nothing else', () => {
  it('should hand a landing to the trail and leave who the page signs in alone', () => {
    const { told, trail } = build();
    const identities = new TypedIdentities(() => 0, trail);
    identities.typed('s1', 'work-pg-1', 'a.test', 'alice@example.test');
    identities.landed('work-pg-1', 'https://a.test/', 'lifetime-1');
    should(told.length).equal(1);
    should(identities.at('s1', 'work-pg-1', 'a.test')).equal('alice@example.test');
  });
});
