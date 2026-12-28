import { describe, it } from 'bun:test';
import should from 'should';
import { bindFailureWords, portProblem } from '../../../src/adapters/daemon/port-free.ts';

describe('why a port cannot be bound right now', () => {
  it('should say a port held by another listener is in use, and nothing once it lets go', async () => {
    const holder = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
    const port = holder.port ?? 0;
    should(port).be.above(0);
    should(await portProblem('127.0.0.1', port)).equal('is already in use by another process');
    await holder.stop(true);
    should(await portProblem('127.0.0.1', port)).equal(undefined);
  });

  it('should refuse a host that is not an address of this computer, with the host named', async () => {
    // A documentation address (TEST-NET-3) no computer owns: binding it fails with EADDRNOTAVAIL.
    const problem = await portProblem('203.0.113.7', 1);
    should(problem).equal('cannot be used: 203.0.113.7 is not an address of this computer');
  });

  it('should word every other bind failure a person can act on, never with the error text', () => {
    should(bindFailureWords('EACCES', '127.0.0.1')).equal('cannot be used: this user is not allowed to bind it');
    should(bindFailureWords('ENOTFOUND', 'nowhere.invalid')).equal(
      'cannot be used: the host nowhere.invalid does not resolve',
    );
    should(bindFailureWords('EAI_AGAIN', 'nowhere.invalid')).equal(
      'cannot be used: the host nowhere.invalid does not resolve',
    );
    should(bindFailureWords('EMFILE', 'h')).equal('cannot be used: the bind failed (EMFILE)');
    should(bindFailureWords(undefined, 'h')).equal('cannot be used: the bind failed (no error code)');
  });
});
