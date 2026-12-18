import { describe, it } from 'bun:test';
import should from 'should';
import { state } from '@ferretry/kernel/host';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { ApiRequest, CallContext, StatePort } from '@ferretry/kernel/contract';
import { WARDEN_EPISODE_KEY } from '../../contract/index.ts';
import { episodeFingerprint } from '../../daemon/adapters/index.ts';
import { wardenRoutes } from '../../daemon/routes.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import manifest from '../../manifest.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel } from '../support/kernel.ts';

/**
 * A damaged `episode-key.json` over the REAL host state port (the kernel's own damage policy, on an in-memory disk): only the
 * command prompts fail closed. The Warden keeps sweeping, and no fresh key is ever minted over the damaged file.
 */

const HOME = '/home/test';
const KEY_FILE = `${HOME}/state/warden/episode-key.json`;

function world() {
  const fs = state.createMemoryHostFs();
  const reported: state.StateDamageEvent[] = [];
  const port: StatePort = state.createStatePort({
    home: HOME,
    pluginId: 'warden',
    files: manifest.data.state,
    fs,
    report: event => void reported.push(event),
  });
  return { fs, port, reported };
}

const call = (method: string, path: string): CallContext => ({
  request: {
    method,
    path,
    query: new Map(),
    headers: new Map(),
    arrival: { kind: 'carried', carrier: 'relay' },
    text: async () => '',
  } as unknown as ApiRequest,
  params: new Map(),
});

describe('a damaged episode key', () => {
  it('is no damage of the subsystem: the file reads as nothing, and the kernel journals why', async () => {
    const { fs, port, reported } = world();
    fs.seed(KEY_FILE, '{ not json', 0o600);
    const read = await port.read(WARDEN_EPISODE_KEY);
    should(read).eql({ ok: true, value: undefined });
    should(reported.map(event => [event.policy, event.damage.file])).eql([
      ['narrower', 'state/warden/episode-key.json'],
    ]);
  });

  it('is never replaced by a fresh key: update answers the damage, and the file is left as it was', async () => {
    const { fs, port } = world();
    fs.seed(KEY_FILE, '{ not json', 0o600);
    let minted = 0;
    const kept = await port.update(WARDEN_EPISODE_KEY, current => {
      minted += 1;
      return current ?? { format: 1 as const, key: 'ab'.repeat(32) };
    });
    should(kept.ok).equal(false);
    should(minted).equal(0);
    should(fs.snapshot().get(KEY_FILE)).equal('{ not json');
  });

  it('fails the episode digest closed, with the kernel’s sentence, again on every look until the file is repaired', async () => {
    const { fs, port } = world();
    fs.seed(KEY_FILE, '{ not json', 0o600);
    const digest = episodeFingerprint(port, () => new Uint8Array(32).fill(7));
    for (const _look of [1, 2]) {
      await digest('ls').then(
        () => should.fail('expected a refusal', 'a digest'),
        (error: unknown) => should(error).be.instanceOf(Error),
      );
    }
    should(fs.snapshot().get(KEY_FILE)).equal('{ not json');
    // The owner moves the damaged file aside: the next look makes a key, and the Warden's command prompts work again.
    fs.seed(KEY_FILE, JSON.stringify({ format: 1, key: '07'.repeat(32) }), 0o600);
    should(await digest('ls')).match(/^[0-9a-f]{32}$/u);
  });

  it('leaves the Warden sweeping: a run answers 200 and a time while the key is damaged', async () => {
    const { fs, port } = world();
    fs.seed(KEY_FILE, '{ not json', 0o600);
    const fake = fakeKernel();
    const { asks } = wardenAsks();
    const ferrets = new FakeFerrets();
    const subsystem = createWardenSubsystem({
      kernel: { ...fake.kernel, state: port },
      ferrets,
      conversation: fakeConversation(),
      asks,
      usage: () => undefined,
      board: () => undefined,
    });
    const routes = wardenRoutes(subsystem, ferrets);
    const response = await routes['POST /v1/warden/run'](call('POST', '/v1/warden/run'));
    should(response.status).equal(200);
    should(typeof JSON.parse(response.body).sweptAt).equal('string');
    should(fs.snapshot().get(KEY_FILE)).equal('{ not json');
  });
});
