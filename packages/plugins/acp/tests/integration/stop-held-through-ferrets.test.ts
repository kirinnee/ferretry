import { afterEach, expect, test } from 'bun:test';
import type { FerretRecord } from '@ferretry/core-ferrets/contract';
import { T0 } from '@ferretry/core-ferrets/contract/testing';
// The named exemption of `scripts/validate/acp-ferrets-door-exemption.ts`: Ferrets' REAL door, as the send path opens it.
import { openHarness } from '../../../../core/ferrets/daemon/lib/ferrets/harness-facade.ts';
import { StopFirst } from '../../../../core/ferrets/daemon/lib/ferrets/stop-first.ts';
import { acpHarness } from '../../daemon/lib/harness.ts';
import { FERRET, until, type World, world } from '../support/world.ts';

/**
 * THE ID GOES THE WHOLE ROAD. A message to an ACP agent does not come by the runner's queue: the send path asks Ferrets' door, the door hands the
 * words to the harness, and the harness gives them to the runner's `send`. So the runner can say "never sent" of a message only when every one of
 * those hands the message's id on. A row that calls the runner itself cannot see one that drops it.
 */
const worlds: World[] = [];
afterEach(async () => {
  for (const made of worlds.splice(0)) {
    await made.runner.shutdown();
    await made.done();
  }
});

const prompts = async (w: World): Promise<number> =>
  (await w.methods()).filter(method => method === 'session/prompt').length;

test('two messages wait in a busy turn and the ferret is stopped: the door says of both that they were never sent, and of the first that it was', async () => {
  const w = await world();
  worlds.push(w);
  const started = await w.runner.start(
    await w.spec({ prompts: [[{ hang: true }], [{ end: 'end_turn' }], [{ end: 'end_turn' }]], closeLiveMs: 50 }),
  );
  if (!started.ok) throw new Error(`the invented ACP agent did not start: ${started.error}`);
  const harness = acpHarness(
    {
      key: 'example',
      title: 'Example',
      version: '1.0.0',
      command: ['example-agent'],
      resume: 'session/resume',
    } as never,
    { acp: () => w.runner, quirks: new Map() } as never,
  );
  const record: FerretRecord = {
    format: 1,
    id: FERRET,
    name: 'example',
    role: 'lead',
    harness: harness.key,
    runner: 'acp',
    folder: '/work',
    state: 'working',
    handle: started.value.handle,
    createdAt: T0,
    stateAt: T0,
  };
  const door = await openHarness(
    {
      registry: { get: () => record },
      requireMayTouch: () => undefined,
      ports: { runner: () => w.runner, harness: () => harness },
      stopFirst: new StopFirst(),
    },
    FERRET,
  );
  if (door === undefined) throw new Error('the door did not open');

  const left = { ok: true, value: 'left' } as const;
  expect(await door.queue('Invented first words.', { sendId: 'send-1' })).toEqual(left);
  await until(async () => (await prompts(w)) === 1);
  expect(await door.queue('Invented second words.', { sendId: 'send-2' })).toEqual(left);
  expect(await door.queue('Invented third words.', { sendId: 'send-3' })).toEqual(left);
  expect(await door.neverSent?.('send-2')).toBe(false);

  await w.runner.stop(started.value.handle, 'polite', FERRET);

  expect(await prompts(w)).toBe(1);
  expect(await door.neverSent?.('send-2')).toBe(true);
  expect(await door.neverSent?.('send-3')).toBe(true);
  expect(await door.neverSent?.('send-1')).toBe(false);
});
