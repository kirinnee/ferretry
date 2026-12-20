import { describe, it } from 'bun:test';
import should from 'should';
import { fakeProxies, fakeProxy } from '@ferretry/plugin-proxies/contract/testing';
import { BrowsersConfigSchema } from '../../../contract/index.ts';
import { PoolRouting } from '../../../daemon/proxy/pool.ts';

/** `kernel.state.update` over one in-memory document. */
function memoryState() {
  const box: { value: Record<string, string> | undefined } = { value: undefined };
  return {
    box,
    update: async (_file: unknown, change: (current: Record<string, string> | undefined) => Record<string, string>) => {
      box.value = change(box.value);
      return { ok: true };
    },
  };
}

const POOL = [
  fakeProxy('a', 'http://a.example:80'),
  fakeProxy('b', 'http://b.example:80', 'pw'),
  fakeProxy('c', 'http://c.example:80'),
];

function routing(yaml: unknown, options: { down?: readonly string[]; off?: boolean; pool?: typeof POOL } = {}) {
  const state = memoryState();
  const config = BrowsersConfigSchema.parse(yaml);
  const routes = new PoolRouting({
    config: () => config,
    proxies: () => (options.off === true ? undefined : fakeProxies(options.pool ?? POOL)),
    state: state as never,
    probe: {
      run: async ({ endpoint }) =>
        (options.down?.includes(endpoint.host.split('.')[0] ?? '')
          ? { ok: false, errorClass: 'timeout' }
          : { ok: true }) as never,
    },
  });
  return { routes, state };
}

describe('the pool in a launch', () => {
  it('should send two launches of a rotating identity through different pool entries', async () => {
    const { routes, state } = routing({ identities: { fresh: { proxyMode: 'rotate' } } });
    const first = await routes.route('fresh');
    const second = await routes.route('fresh');
    const third = await routes.route('fresh');
    should([first?.setting.url, second?.setting.url, third?.setting.url]).eql([
      'http://a.example:80',
      'http://b.example:80',
      'http://c.example:80',
    ]);
    should(second?.credentials?.password).equal('pw');
    should(state.box.value).eql({ fresh: 'c' });
  });

  it('should keep an identity that was opened before on the proxy it used, whatever the pool does', async () => {
    const { routes, state } = routing({ identities: { work: { proxyMode: 'sticky' } } });
    state.box.value = { work: 'b' };
    const first = await routes.route('work');
    const again = await routes.route('work');
    should([first?.setting.url, again?.setting.url]).eql(['http://b.example:80', 'http://b.example:80']);
  });

  it('should leave every identity as it was while none of them opted in, whatever the pool holds', async () => {
    const { routes, state } = routing({ identities: { work: { stealth: false } } });
    state.box.value = { work: 'b' };
    should(await routes.route('work')).be.undefined();
    should(await routes.route('never-seen')).be.undefined();
    should(state.box.value).eql({ work: 'b' });
  });

  it('should wait and say its proxy is gone, not go direct, when a sticky identity has no pool left', async () => {
    const { routes, state } = routing({ identities: { work: { proxyMode: 'sticky' } } }, { pool: [] });
    state.box.value = { work: 'b' };
    const refusal = await routes.route('work').then(
      () => undefined,
      error => (error as Error).message,
    );
    should(refusal).match(/waiting.*"b" is not in the pool any more/u);
  });

  it("should wait, not go direct, when a sticky identity's Proxies plugin is turned off", async () => {
    const { routes, state } = routing({ identities: { work: { proxyMode: 'sticky' } } }, { off: true });
    state.box.value = { work: 'b' };
    const refusal = await routes.route('work').then(
      () => undefined,
      error => (error as Error).message,
    );
    should(refusal).match(/Proxies plugin is off.*waits and will not go direct/u);
  });

  it('should refuse the launch, not go direct or elsewhere, when a sticky proxy is dead', async () => {
    const { routes } = routing({ identities: { work: { proxyMode: 'sticky', pool: 'b' } } }, { down: ['b'] });
    const refusal = await routes.route('work').then(
      () => undefined,
      error => (error as Error).message,
    );
    should(refusal).match(/waiting.*"b" is not answering/u);
  });

  it('should leave an identity with its own proxy, or a machine proxy, alone', async () => {
    const own = routing({ identities: { work: { proxy: { url: 'http://own.example:1' } } } });
    should(await own.routes.route('work')).be.undefined();
    const machine = routing({ proxy: { url: 'http://machine.example:1' } });
    should(await machine.routes.route('agent')).be.undefined();
    const explicit = routing({
      proxy: { url: 'http://machine.example:1' },
      identities: { agent: { proxyMode: 'rotate' } },
    });
    should((await explicit.routes.route('agent'))?.setting.url).equal('http://a.example:80');
  });

  it('should go as before with Proxies off, and refuse an identity that asked for the pool', async () => {
    should(await routing({}, { off: true }).routes.route('agent')).be.undefined();
    const asked = routing({ identities: { work: { proxyMode: 'rotate' } } }, { off: true });
    const refusal = await asked.routes.route('work').then(
      () => undefined,
      error => (error as Error).message,
    );
    should(refusal).match(/Proxies plugin is off/u);
  });

  it('should not touch a machine with no pool unless an identity asked for it', async () => {
    const empty = routing({}, { pool: [] });
    should(await empty.routes.route('agent')).be.undefined();
    const asked = routing({ identities: { work: { proxyMode: 'rotate' } } }, { pool: [] });
    const refusal = await asked.routes.route('work').then(
      () => undefined,
      error => (error as Error).message,
    );
    should(refusal).match(/pool is empty/u);
  });
});
