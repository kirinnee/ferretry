/** XX kernel.updateHost: the real detached launch of a stand-in `fy` and the report it writes (the port's answers are `tests/unit/host/update-host.test.ts`). */
import { afterAll, describe, expect, test } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { defineState } from '../../../contract/define.ts';
import { updateHostFor } from '../../../host/adapters/update-host.ts';
import { bootHost, type HostOptions } from '../../../host/host.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { fixedClock } from '../../../testing/clock.ts';

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

const facts = {
  argv0: '/home/owner/.nix-profile/bin/fyd',
  execPath: '/nix/store/abc-ferretry/bin/fyd',
  main: '/$bunfs/root/fyd',
  workingDirectory: '/',
  platform: 'linux',
};

describe('XX kernel.updateHost launch -> report round trip', () => {
  // A report path that is NOT the host's old spelling, so a second hard-coded path would miss the file.
  const REPORT = defineState({
    name: 'report',
    path: 'last/update-report.json',
    store: 'json',
    format: 1,
    schema: z.object({ outcome: z.string() }),
  });
  const LOG = defineState({ name: 'log', path: 'last/update.out', store: 'opaque', format: 1 });

  test('a fake fy writes the report where --report says, and the plugin reads it through its declared state def', async () => {
    const root = await mkdtemp(`${tmpdir()}/update-roundtrip-`);
    roots.push(root);
    const home = `${root}/home`;
    const bin = `${root}/bin`;
    await Bun.write(`${bin}/.keep`, '');
    const argvLog = `${root}/argv.txt`;
    // The stand-in client: records its argv, then writes the report to whatever follows --report.
    await writeFile(
      `${bin}/fy`,
      [
        '#!/bin/sh',
        `printf '%s\\n' "$@" > '${argvLog}'`,
        'while [ "$#" -gt 0 ]; do',
        '  if [ "$1" = "--report" ]; then',
        '    mkdir -p "$(dirname "$2")"',
        '    printf \'{"format":1,"outcome":"done"}\' > "$2"',
        '  fi',
        '  shift',
        'done',
        '',
      ].join('\n'),
    );
    await chmod(`${bin}/fy`, 0o755);
    const seen: { launch?: () => Promise<unknown>; read?: () => Promise<unknown> } = {};
    const updates = definePlugin({
      id: 'updates',
      title: 'Updates',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      permissions: { updateHost: true },
      data: { state: [REPORT, LOG] },
    });
    const adapters: HostOptions['adapters'] = {
      ...realAdapters(home, () => {}, { binary: 'fy' }),
      clock: fixedClock(),
      homeLock: async () => ({ release: async () => {} }),
      updateHost: updateHostFor({
        home,
        binary: 'fy',
        release: '5.0.0',
        process: { ...facts, argv0: `${bin}/fyd`, execPath: `${bin}/fyd`, workingDirectory: root },
        environment: { PATH: '/usr/bin:/bin' },
      }),
    };
    const outcome = await bootHost({
      home,
      version: '5.0.0',
      adapters,
      implementations: [
        implementDaemon(updates, {
          build: ({ kernel }) => {
            seen.launch = async () => await kernel.updateHost.launchUpdate('5.1.0');
            seen.read = async () => await kernel.state.read(REPORT);
            return {};
          },
        }),
      ],
    });
    try {
      if (outcome.kind !== 'running') throw new Error(outcome.sentence);
      expect(await seen.launch?.()).toEqual({ kind: 'started' });
      let report: unknown;
      for (let attempt = 0; attempt < 100 && report === undefined; attempt += 1) {
        await Bun.sleep(50);
        const read = (await seen.read?.()) as { ok: boolean; value?: { outcome: string } } | undefined;
        report = read?.ok === true ? read.value : undefined;
      }
      expect(report).toEqual({ outcome: 'done' });
      expect(await readFile(`${home}/state/updates/last/update-report.json`, 'utf8')).toContain('"done"');
      expect((await readFile(argvLog, 'utf8')).trim().split('\n')).toEqual([
        'update',
        '--run',
        '--yes',
        '--to',
        '5.1.0',
        '--report',
        `${home}/state/updates/last/update-report.json`,
      ]);
    } finally {
      if (outcome.kind === 'running') await outcome.host.stop();
    }
  });
});
