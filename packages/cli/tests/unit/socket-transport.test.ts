import { describe, it } from 'bun:test';
import should from 'should';
import { type FeedSocket, HttpTransport } from '../../src/adapters/daemon/http-transport.ts';
import { SessionCredentialGateway } from '../../src/adapters/agent-tools/session-credential-gateway.ts';
import { isLocalDaemonUrl } from '../../src/lib/address.ts';

const CREDENTIAL = 'Bearer unit-test-only';

/** A turn of the event loop is no wait: the refusals settle in microtasks, so spin until they have. */
const until = async (done: () => boolean): Promise<void> => {
  for (let turns = 0; !done(); turns += 1) {
    if (turns > 10_000) throw new Error('timed out waiting');
    await new Promise<void>(resolve => setImmediate(resolve));
  }
};

describe('DaemonTransport.socket refuses before it opens one', () => {
  it('follows send’s rules: an address that is not this machine is refused before the credential is read or a socket opened', async () => {
    const reads = { count: 0 };
    let opens = 0;
    const closed: string[] = [];
    const transport = new HttpTransport({
      baseUrl: async () => 'https://daemon.example',
      authorization: async () => {
        reads.count += 1;
        return CREDENTIAL;
      },
      beforeSend: async address => {
        if (!isLocalDaemonUrl(address)) throw new Error(`refusing to send the daemon admin token to ${address}`);
      },
      feedSocket: (): FeedSocket => {
        opens += 1;
        throw new Error('must not open');
      },
    });

    transport.socket('/v1/events', { onFrame: () => {}, onClose: reason => closed.push(reason) });
    await until(() => closed.length > 0);

    should(closed).deepEqual(['refusing to send the daemon admin token to https://daemon.example']);
    should(reads.count).equal(0);
    should(opens).equal(0);
  });

  it('the ferret gateway’s own guard refuses an address that is not this machine, and opens no socket', async () => {
    const closed: string[] = [];

    new SessionCredentialGateway({ baseUrl: async () => 'http://192.0.2.1:1', bearer: 'fys_unit-test-only' }).socket(
      '/v1/events',
      { onFrame: () => {}, onClose: reason => closed.push(reason) },
    );
    await until(() => closed.length > 0);

    should(closed).deepEqual([
      'a ferret’s fy talks only to the daemon on this machine, and http://192.0.2.1:1 is not on it',
    ]);
  });

  it('refuses a path that names another host, before the credential is read', async () => {
    const reads = { count: 0 };
    let opens = 0;
    const closed: string[] = [];
    const transport = new HttpTransport({
      baseUrl: async () => 'http://127.0.0.1:7457',
      authorization: async () => {
        reads.count += 1;
        return CREDENTIAL;
      },
      feedSocket: (): FeedSocket => {
        opens += 1;
        throw new Error('must not open');
      },
    });

    transport.socket('//elsewhere.example/v1/events', { onFrame: () => {}, onClose: reason => closed.push(reason) });
    await until(() => closed.length > 0);

    should(closed).deepEqual(['a stream path must stay on the daemon address']);
    should(reads.count).equal(0);
    should(opens).equal(0);
  });

  it('never opens a stream closed before the address was judged', async () => {
    const reads = { count: 0 };
    let opens = 0;
    const transport = new HttpTransport({
      baseUrl: async () => 'http://127.0.0.1:7457',
      authorization: async () => {
        reads.count += 1;
        return CREDENTIAL;
      },
      feedSocket: (): FeedSocket => {
        opens += 1;
        throw new Error('must not open');
      },
    });

    transport.socket('/v1/events', { onFrame: () => {}, onClose: () => {} }).close();
    for (let turn = 0; turn < 5; turn += 1) await new Promise<void>(resolve => setImmediate(resolve)); // let any open happen

    should(opens).equal(0);
  });
});
