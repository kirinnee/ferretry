import { describe, it } from 'bun:test';
import should from 'should';
import type { BrowserLoginFacts } from '../../../contract/port.ts';
import { PageLifetime } from '../../../daemon/pages/lifetime.ts';
import { RecoveryPage, type RecoveryBrowser } from '../../../daemon/tools/recovery-page.ts';
import { signInReader } from '../../../daemon/tools/sign-in-reader.ts';

/**
 * THE DRIVE'S OWN READER. The kernel stamps what runs outside a call as the ferret's, and the Vault's sign-in lock refuses the ferret
 * on the tab from the first typed value: through `kernel.act` the drive would be blind. Here a runner that refuses everything stands for
 * that lock, and the drive's page still reads.
 */

const refuseAll: typeof signInReader = async () => ({
  ok: false,
  error: { refused: 'input_pending' },
});

const facts: BrowserLoginFacts = {
  host: 'login.example.com',
  url: 'https://login.example.com/step',
  login: true,
  chooser: false,
  passwordForm: true,
  fields: [{ selector: '#password', role: 'password' }],
  buttons: [],
  verify: false,
  step: { kind: 'password', fields: [{ selector: '#password', role: 'password' }] },
};

function pageOn(act: typeof signInReader) {
  const lifetime = new PageLifetime();
  const calls: string[] = [];
  const browser: RecoveryBrowser = {
    pageLifetime: () => lifetime,
    status: async () => ({ pages: [{ id: 'p1', identity: 'agent' }] }) as never,
    actOnPage: async (_session, _key, action, guard) => {
      calls.push(action.action);
      const page = {
        document: async () => 'd1',
        host: async () => facts.host,
        origin: async () => 'https://login.example.com',
        login: async () => facts,
      };
      const after = await guard?.(page as never);
      await after?.(page as never);
      return {} as never;
    },
  };
  const control = { lifetime, guard: () => undefined, handOver: async () => undefined };
  return {
    calls,
    page: new RecoveryPage(
      browser,
      act,
      { sessionId: 'f1', page: 'p1', identity: 'agent', from: '', origin: '' },
      control as never,
    ),
  };
}

describe('the drive reads through its own runner', () => {
  it('should read the page where the kernel runner, standing under the lock, refuses everything', async () => {
    const lock = pageOn(refuseAll);
    await should(lock.page.read([])).be.rejected();
    const own = pageOn(signInReader);
    const look = await own.page.read([]);
    should(look?.facts.step?.kind).equal('password');
    should(own.calls).eql(['read']);
  });

  it('should refuse every op but a read, and never run the work it was handed', async () => {
    let ran = 0;
    for (const op of ['press', 'type', 'navigate', 'script', 'picture', 'open', 'close', 'stream', 'upload'] as const) {
      const answer = await signInReader({ kind: 'page', id: 'p1' } as never, op as never, async () => {
        ran += 1;
        return { kind: 'content' } as never;
      });
      should(answer.ok).equal(false);
    }
    should(ran).equal(0);
  });

  it("should refuse a press made through the drive's own page", async () => {
    const own = pageOn(signInReader);
    const look = await own.page.read([]);
    if (look === undefined) throw new Error('expected a look');
    await should(own.page.click({ do: 'click', selector: '#go', origins: [], provider: false }, look)).be.rejected();
    should(own.calls).eql(['read']);
  });
});
