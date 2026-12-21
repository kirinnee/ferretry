import { afterEach, expect, spyOn, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import { config, scopedLog, state } from '@ferretry/kernel/host';
import accounts from '../../../daemon/index.ts';
import manifest from '../../../manifest.ts';
import { SshGrants } from '../../../daemon/lib/ssh-keys/grants.ts';
import { GrantAgents } from '../../../daemon/lib/ssh-keys/grant-agents.ts';

const undo: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const run of undo.splice(0).reverse()) await run();
});
const need = { ferret: 'new-ferret', account: 'DEPLOY', server: 'ss_00000000', target: 'deploy@box' };

async function world() {
  const fs = state.createMemoryHostFs();
  const clock = fixedClock();
  const def = manifest.data.config[0];
  if (def?.shape !== 'file') throw new Error('accounts config is a file');
  const files = config.createConfigFiles({
    home: '/home/fy',
    fs,
    clock,
    log: scopedLog(() => undefined, 'reload'),
    binary: 'fy',
    defs: [{ plugin: 'accounts', def }],
  });
  await files.write('accounts', def, undefined, 'switches:\n  DEPLOY: ask-first\n');
  let grants: SshGrants | undefined;
  const original = SshGrants.prototype.accountEnded;
  const capture = spyOn(SshGrants.prototype, 'accountEnded').mockImplementation(function (this: SshGrants, account) {
    grants = this;
    return original.call(this, account);
  });
  undo.push(() => capture.mockRestore());
  const h = await testHost({
    plugins: [accounts],
    clock,
    configPorts: plugin => files.port(plugin),
    fakes: {
      gate: { audit: async () => undefined },
      vault: new FakeVault(),
      asks: new StubAsksV2Store().view('accounts'),
      sealed: new FakeSealedDocuments(),
    },
  });
  undo.push(() => h.stop());
  await h.runJob('accounts.sign-in-rules');
  expect(
    (await h.request('PUT', '/v1/accounts/DEPLOY', { as: owner(), body: { label: 'Deploy', kind: 'ssh-key' } })).status,
  ).toBe(200);
  expect((await h.request('POST', '/v1/accounts/DEPLOY/ssh-key', { as: owner(), body: { make: true } })).status).toBe(
    200,
  );
  if (grants === undefined) throw new Error('missing SSH grant service');
  await files.write('accounts', def, undefined, 'switches:\n  DEPLOY: ask-first\n');
  return { fs, clock, files, grants, def, effective: () => files.port('accounts').file(def) };
}

test.each(['unchanged', 'rejected', 'failed'] as const)(
  'reload %s freezes grants before the first file read and releases them under the surviving policy',
  async mode => {
    const w = await world();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const read = w.fs.readTail;
    w.fs.readTail = async (path, maximum) => {
      if (path === '/home/fy/config/accounts.yaml') {
        entered.resolve();
        await release.promise;
      }
      return await read(path, maximum);
    };
    if (mode === 'rejected') w.fs.seed('/home/fy/config/accounts.yaml', 'switches: [');
    if (mode === 'failed') {
      w.fs.seed('/home/fy/config/accounts.yaml', 'switches:\n  DEPLOY: never\n');
      w.fs.writeAtomic = async () => {
        throw new Error('disk write failed');
      };
    }
    const reload = w.files.reload().catch(() => undefined);
    await entered.promise;
    expect(await w.grants.need(need)).toMatchObject({ kind: 'unavailable' });
    release.resolve();
    await reload;
    expect(w.effective()).toMatchObject({ switches: { DEPLOY: 'ask-first' } });
    expect(await w.grants.need(need)).toMatchObject({ kind: 'asked' });
  },
);

test.each(['timeout', 'failed'] as const)(
  'a %s stop publishes Never within the bound, reports unconfirmed exit, and refuses grants throughout',
  async mode => {
    const w = await world();
    const entered = Promise.withResolvers<void>();
    const stopping = Promise.withResolvers<void>();
    const stop = spyOn(GrantAgents.prototype, 'prepareAccountEnd').mockImplementation(() => {
      entered.resolve();
      return mode === 'timeout' ? stopping.promise : Promise.reject(new Error('sensitive subprocess output'));
    });
    const unconfirmed = spyOn(GrantAgents.prototype, 'auditUnconfirmed');
    undo.push(
      () => stop.mockRestore(),
      () => unconfirmed.mockRestore(),
    );
    w.fs.seed('/home/fy/config/accounts.yaml', 'switches:\n  DEPLOY: never\n');
    const reload = w.files.reload();
    await entered.promise;
    expect(await w.grants.need(need)).toMatchObject({ kind: 'unavailable' });
    if (mode === 'timeout') {
      await w.clock.advance(1_999);
      expect(w.effective()).toMatchObject({ switches: { DEPLOY: 'ask-first' } });
      await w.clock.advance(1);
    }
    await reload;
    expect(w.effective()).toMatchObject({ switches: { DEPLOY: 'never' } });
    expect(unconfirmed).toHaveBeenCalledWith('DEPLOY');
    expect(await w.grants.need(need)).toMatchObject({ kind: 'unavailable' });
    stopping.resolve();
  },
);
