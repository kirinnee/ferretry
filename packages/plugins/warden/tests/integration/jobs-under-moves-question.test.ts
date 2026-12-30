/**
 * What the Warden answers when Logins asks what becomes of the background jobs in the way of a move, over the REAL host and the kernel's real
 * config reader: the owner is told of it once, so an answer that is not known must be none at all, and one that is not true here too.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import type { Log } from '@ferretry/kernel/contract';
import { config, state } from '@ferretry/kernel/host';
import { fixedClock, type TestHost, testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { FakeVault } from '../../../../core/vault/contract/testing/index.ts';
import { fakeLogins, sampleLogin } from '../../../logins/contract/testing/index.ts';
import warden from '../../daemon/index.ts';
import { fakeAsks } from '../support/asks.ts';

const PATH = '/home/fy/config/warden.yaml';
const NOW = '2026-12-30T10:00:00.000Z';
const quiet = { debug() {}, info() {}, warn() {}, error() {}, child: () => quiet } as unknown as Log;
const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});

/** A computer with this `warden.yaml` (none: left out), and the question as Logins got it. */
async function asked(text?: string, platform = 'linux') {
  const fs = state.createMemoryHostFs();
  const files = config.createConfigFiles({
    home: '/home/fy',
    fs,
    clock: fixedClock(NOW),
    log: quiet,
    binary: 'fy',
    defs: (warden.manifest.data?.config ?? []).map(def => ({ plugin: 'warden', def })),
    judge: () => false,
  });
  const write = async (next: string): Promise<void> => {
    fs.seed(PATH, next);
    await files.reload();
  };
  if (text === undefined) await files.reload();
  else await write(text);
  let question: (() => Promise<unknown>) | undefined;
  const logins = Object.assign(fakeLogins([sampleLogin('work')]), {
    jobsUnderMoves: (ask: () => Promise<unknown>) => {
      question = ask;
    },
  });
  const host = await testHost({
    plugins: [warden],
    clock: fixedClock(NOW),
    configPorts: plugin => files.port(plugin),
    selfCounters: { platform, io: async () => '', stat: async () => '' },
    fakes: {
      ferrets: new FakeFerrets(),
      conversation: fakeConversation(),
      vault: new FakeVault(),
      asks: fakeAsks(),
    },
    uses: { logins },
  });
  hosts.push(host);
  if (question === undefined) await host.runJob('warden-arm');
  if (question === undefined) throw new Error('Logins was never given the question');
  return { answer: question, write };
}

const NO = 'autoMove:\n  forceStopBackground: false\n';

describe('what becomes of the background jobs in the way of a move, as the owner is to hear it', () => {
  it('should answer that nobody set it on a computer with no file, and the "no" where the file holds one', async () => {
    expect(await (await asked()).answer()).toEqual({ says: 'unset', minutes: 5 });
    expect(await (await asked(NO)).answer()).toEqual({ says: 'no', minutes: 5 });
  });

  it('should answer nothing while the file is there and cannot be read, and what it says once it can', async () => {
    const w = await asked(`${NO}  aKeyOfALaterRelease: 1\n`);

    const unread = await w.answer();
    await w.write(NO);

    expect(unread).toBeUndefined();
    expect(await w.answer()).toEqual({ says: 'no', minutes: 5 });
  });

  it('should answer nothing where no job can be stopped, whatever the file says', async () => {
    expect(await (await asked(undefined, 'darwin')).answer()).toBeUndefined();
    expect(await (await asked(NO, 'darwin')).answer()).toBeUndefined();
  });
});
