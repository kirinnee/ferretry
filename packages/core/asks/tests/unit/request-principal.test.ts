/**
 * WHO an agenda request id belongs to is decided from the credential the connection proved, and nothing a client sends:
 * the host's admin token is one identity, a device is its holder, a connector is its grant.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { requestPrincipal } from '../../contract/index.ts';

describe('requestPrincipal', () => {
  it('should name the host one identity, whichever tool of the host it is', () => {
    should(requestPrincipal({ tokenClass: 'admin' })).equal('host');
    should(requestPrincipal(undefined)).equal('host');
  });

  it('should keep device holders, connector grants and ferrets distinct from the host and each other', () => {
    const names = [
      requestPrincipal({ tokenClass: 'admin' }),
      requestPrincipal({ tokenClass: 'device', principal: { holder: 'phone' } }),
      requestPrincipal({ tokenClass: 'device', principal: { holder: 'tablet' } }),
      requestPrincipal({ tokenClass: 'connector', grant: 'g1' }),
      requestPrincipal({ tokenClass: 'connector', grant: 'g2' }),
      requestPrincipal({ tokenClass: 'ferret', ferret: 'f1' }),
      requestPrincipal({ tokenClass: 'warden' }),
    ];
    should(new Set(names).size).equal(names.length);
  });
});
