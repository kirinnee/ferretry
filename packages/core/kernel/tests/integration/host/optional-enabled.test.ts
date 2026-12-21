import { expect, test } from 'bun:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { AdmissionPort, definePort, defineState } from '../../../contract/index.ts';
import { definePlugin, implementDaemon, type UsesHandle } from '../../../manifest/index.ts';
import { bootHost, type RunningHost } from '../../../host/host.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { recordingAdmission } from '../../unit/host/fixtures.ts';

for (const mode of ['serving', 'off', 'failed', 'damaged'] as const)
  test(`optional provider configured-on is independent of ${mode}`, async () => {
    // Arrange
    const parent = await mkdtemp(`${tmpdir()}/fy-optional-`);
    const home = `${parent}/home`;
    const token = definePort<{ value: number }>('fixture-optional');
    const file = defineState({
      name: 'fixture',
      path: 'fixture.json',
      store: 'json',
      format: 1,
      schema: z.strictObject({ format: z.literal(1) }),
    });
    let handle: UsesHandle<{ value: number }> | undefined;
    let fail = false;
    const gate = implementDaemon(
      definePlugin({
        id: 'gate',
        title: 'Gate',
        version: '5.0.0',
        api: 5,
        core: true,
        kinds: [],
        provides: { admission: AdmissionPort },
      }),
      { build: () => ({ provides: { admission: recordingAdmission() } }) },
    );
    const provider = implementDaemon(
      definePlugin({
        id: 'fixture-provider',
        title: 'Provider',
        version: '5.0.0',
        api: 5,
        core: false,
        kinds: [],
        provides: { fixture: token },
        data: { state: [file] },
      }),
      {
        build: () => {
          if (fail) throw new Error('fixture failed');
          return { provides: { fixture: { value: 1 } } };
        },
      },
    );
    const consumer = implementDaemon(
      definePlugin({
        id: 'fixture-consumer',
        title: 'Consumer',
        version: '5.0.0',
        api: 5,
        core: false,
        kinds: [],
        uses: { fixture: token },
      }),
      {
        build: ctx => {
          handle = ctx.uses.fixture;
          return {};
        },
      },
    );
    let running: RunningHost | undefined;
    const boot = async () => {
      const outcome = await bootHost({
        home,
        version: '5.0.0',
        implementations: [gate, provider, consumer],
        adapters: realAdapters(home, () => {}, { binary: 'fy' }),
        enabled: id => mode !== 'off' || id !== 'fixture-provider',
      });
      if (outcome.kind !== 'running') throw new Error(outcome.sentence);
      running = outcome.host;
    };
    try {
      await boot();
      if (mode === 'damaged' || mode === 'failed') {
        await running?.stop();
        running = undefined;
        if (mode === 'damaged') {
          await mkdir(`${home}/state/fixture-provider`, { recursive: true });
          await writeFile(`${home}/state/fixture-provider/fixture.json`, '{"format":99}');
        } else fail = true;
        await boot();
      }
      // Act + assert: damaged/failed is still ON, never an owner decision to go direct.
      expect(handle?.enabled()).toBe(mode !== 'off');
      expect(handle?.current() !== undefined).toBe(mode === 'serving');
    } finally {
      await running?.stop();
      await rm(parent, { recursive: true, force: true });
    }
  });
