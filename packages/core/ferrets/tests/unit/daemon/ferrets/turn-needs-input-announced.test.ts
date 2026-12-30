import { describe, expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
import type { FerretChangedPayload, RunnerHandle } from '../../../../contract/index.ts';
import { emptyChildEnvironment, FakeHarness, fenced, ferretId, T0 } from '../../../../contract/testing/index.ts';
import { FerretsService, type FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';
import { NO_ASKS } from '../../../support/no-asks.ts';
import { fleetOf } from '../../../support/daemon/turn-watch-fleet.ts';

/**
 * A ferret that finished its turn (`your-turn`) and is then parked on a permission question (`needs-input`) is `idle` both
 * times. The REAL turn watch records the new turn and tells `FerretsService.turnObserved`; the registry state does not move,
 * so nothing is announced on `ferret.changed`. Conversation reads a ferret's stored prompt only for a ferret that was
 * announced (its prompt watch), so the standing question never reaches the Agenda. Fixture values only.
 */
describe('a parked question after a finished turn (the real turn watch over the real Ferrets service)', () => {
  test('is announced as a change of an idle ferret, once, when the watch records it', async () => {
    const announced: FerretChangedPayload[] = [];
    let service: FerretsService | undefined;
    const told: string[] = [];
    const fleet = await fleetOf(
      'your-turn',
      1,
      {},
      {
        registry: 'idle',
        turnObserved: async (ferret, turn) => {
          told.push(turn);
          await service?.turnObserved(ferret, turn);
        },
      },
    );
    const [id] = [...fleet.records.keys()];
    const record = fleet.records.get(id as string);
    if (record === undefined) throw new Error('the fixture has its ferret');
    const registry = new FerretRegistry([{ ...record, id: ferretId(id as string) }]);
    const harness = new FakeHarness();
    const ports: FerretsPorts = {
      now: () => T0,
      newId: () => ferretId('unused'),
      newName: () => 'unused',
      save: async () => {},
      saveTokens: async () => {},
      harness: () => harness,
      harnessKeys: () => [harness.key],
      runner: () => fleet.runner,
      decide: async () => ({ allow: true }),
      launchParts: () => [],
      sitrepSources: () => [],
      instructions: () => [],
      folder: path => ok(fenced(path)),
      changed: payload => void announced.push(payload),
      vault: { childEnvironment: async () => ok(emptyChildEnvironment()) },
      asks: NO_ASKS,
    };
    service = new FerretsService(registry, new FerretTokenDirectory(), ports);
    const settle = async () => await new Promise<void>(resolve => setTimeout(resolve, 0));
    const asking = (handle: RunnerHandle) =>
      fleet.runner.screens.set(handle, { frame: 'ask', working: false, atPrompt: false, permission: true });

    // The pane sits at its prompt: the recorded turn already says so, nothing is told.
    for (let n = 0; n < 2; n += 1) await fleet.tick(() => undefined, n);
    await settle();
    expect(announced).toEqual([]);

    // A permission question appears: the watch records `needs-input` (a confirmed turn) and the service is told.
    for (let n = 2; n < 6; n += 1) await fleet.tick(asking, n);
    await settle();

    // The real watch did tell Ferrets (so the loss is after it), and the registry state never moved.
    expect(told).toEqual(['needs-input']);
    expect(registry.get(ferretId(id as string))?.state).toBe('idle');
    expect(announced.map(change => [change.change, change.previous, change.state])).toEqual([
      ['state', 'idle', 'idle'],
    ]);
  });

  test('tells the pages of a prompt the registry state does not move with, and stays silent when it moves', async () => {
    const pages: string[] = [];
    const settle = async () => await new Promise<void>(resolve => setTimeout(resolve, 0));
    const look = (fleet: Awaited<ReturnType<typeof fleetOf>>) => (handle: RunnerHandle) =>
      fleet.runner.screens.set(handle, { frame: 'ask', working: false, atPrompt: false, permission: true });
    const promptRecorded = (ferret: string) => void pages.push(ferret);

    // Idle before and after: no registry change says that a question stands now.
    const idle = await fleetOf('your-turn', 1, {}, { registry: 'idle', promptRecorded });
    for (let n = 0; n < 4; n += 1) await idle.tick(look(idle), n);
    await settle();
    expect(pages).toEqual(['budget-00']);

    // Working before: the registry moves to idle and announces that itself.
    pages.length = 0;
    const working = await fleetOf('working', 1, {}, { registry: 'working', promptRecorded });
    for (let n = 0; n < 4; n += 1) await working.tick(look(working), n);
    await settle();
    expect(pages).toEqual([]);

    // Still starting: its registry state stays, so nobody else says it.
    const starting = await fleetOf('working', 1, {}, { registry: 'starting', promptRecorded });
    for (let n = 0; n < 4; n += 1) await starting.tick(look(starting), n);
    await settle();
    expect(pages).toEqual(['budget-00']);
  });

  test('wakes no page for a model that the harness names, only for what it asks', async () => {
    const pages: string[] = [];
    const fleet = await fleetOf(
      'your-turn',
      1,
      {},
      { registry: 'idle', promptRecorded: ferret => void pages.push(ferret) },
    );
    const [id] = [...fleet.records.keys()];
    fleet.harness.model = 'made-up-model';
    fleet.harness.grow(ferretId(id as string));
    for (let n = 0; n < 4; n += 1) await fleet.tick(() => undefined, n);
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    expect(await fleet.stateOf(id as string)).toMatchObject({ observedModel: 'made-up-model' });
    expect(pages).toEqual([]);
  });
});
