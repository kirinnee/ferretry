/**
 * The question through the REAL built plugin: after a daemon restart Asks may bind only after the build, so an item still open
 * from before is looked for once it is bound (beforeListen), and the minute's look then closes it. The test host refuses a read
 * of an optional use during the build, exactly as the real host does.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StubAsksV2, StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import daemon, { buildBrowsers } from '../../../daemon/index.ts';
import {
  NO_CHROME_CLOSED,
  NO_CHROME_HOW,
  NO_CHROME_KEY,
  NO_CHROME_LOOK_MS,
} from '../../../daemon/chrome-question/service.ts';
import { quietPairingUses } from '../../support/no-pairing-screen.ts';
import { Tabs } from '../../support/tabs.ts';

const folders: string[] = [];
const named = process.env.FY_CHROME_BIN;
afterEach(() => {
  if (named === undefined) delete process.env.FY_CHROME_BIN;
  else process.env.FY_CHROME_BIN = named;
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe('the no-Chrome item after a restart, through the built plugin', () => {
  test('Asks binds only after the build: the open item is found again, and closes when a Chrome is there', async () => {
    // A Chrome program that exists, named the way the launch's own look reads it: the minute's look finds it on any machine.
    const folder = mkdtempSync(join(tmpdir(), 'no-chrome-built-'));
    folders.push(folder);
    const program = join(folder, 'chrome');
    writeFileSync(program, '#!/bin/sh\n');
    process.env.FY_CHROME_BIN = program;
    // The item the daemon raised before it restarted.
    const store = new StubAsksV2Store();
    const asks = new StubAsksV2(store, 'browsers');
    await asks.raise(
      {
        kind: 'task',
        title: 'Install Google Chrome on Studio Mac?',
        why: 'Willow wants to open a web page, and there is no Chrome on this computer.',
        howToResolve: NO_CHROME_HOW,
        about: { kind: 'machine' },
        raisedBy: 'daemon',
      },
      { requestId: 'browsers.no-chrome:first', raiseKey: NO_CHROME_KEY, mode: 'standing' },
    );
    const tabs = new Tabs();
    const half = implementDaemon(daemon.manifest, {
      build: ctx => buildBrowsers(ctx, { launcher: { launch: async () => tabs.automation } }),
    });
    const host = await testHost({
      plugins: [half],
      uses: {
        ferrets: { get: async () => undefined },
        agentControl: { allows: async () => true },
        asks,
        ...quietPairingUses(),
      },
      fakes: { vault: new FakeVault(), gate: new FakeGate() },
      gate: new StandInAdmission(() => ownerStanding()),
    });
    // The look is running because the item was found when Asks was bound, not because anything asked.
    expect(host.clock.pending()).toBeGreaterThan(0);
    const open = async () => (await asks.find({ key: NO_CHROME_KEY, state: ['open'], limit: 5 })).rows;
    expect(await open()).toHaveLength(1);
    await host.clock.advance(NO_CHROME_LOOK_MS);
    await Bun.sleep(25);
    expect(await open()).toHaveLength(0);
    const done = await asks.find({ key: NO_CHROME_KEY, state: ['answered', 'dismissed', 'archived'], limit: 5 });
    const closed = done.rows[0];
    const item = closed === undefined ? undefined : await asks.show(closed.id);
    expect(item?.closeReason).toBe('source-gone');
    expect(NO_CHROME_CLOSED).toBe('Chrome is installed.');
  });
});
