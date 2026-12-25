import { expect, test } from 'bun:test';
import ferrets from '@ferretry/core-ferrets/daemon';
import { FerretsPort, Harnesses, PERSON_ORIGIN, Runners, type StartRequest } from '@ferretry/core-ferrets/contract';
import { FakeHarness, FakeRunner } from '@ferretry/core-ferrets/contract/testing';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { BORDER_PART } from '../../../daemon/lib/work/borders.ts';
import { as, boot, NEW_TASK } from './harness.ts';

/**
 * THE FIRST START, over the real Ferrets half and the real Board half in one host. The task becomes the ferret's own only after its launch, so
 * what other plugins tell it (`border`) must reach the launch by the task the start names.
 */
const plugin = (id: string, hook: typeof Harnesses | typeof Runners, key: string, part: unknown) =>
  implementDaemon(
    definePlugin({
      id,
      title: `${id} (fake)`,
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook, key } as never] },
    }),
    { build: () => ({ hooks: { [`${hook.name}:${key}`]: part } }) as never },
  );

/** A vault with nothing in it (Board does not depend on the Vault's own fake): a launch asks it for the environment, and that is all. */
const NO_SECRETS = {
  names: async () => [],
  childEnvironment: async () => ({ ok: true, value: { names: [], toJSON: () => ({ names: [] }) } }),
  stillAdmitted: async () => undefined,
};

test('a ferret started on a task carries what another plugin says about that task from its first launch', async () => {
  const harness = new FakeHarness();
  const asked: unknown[] = [];
  const world = await boot({
    directories: { '/work/a': '/work/a', '/work/b': '/work/b' },
    uses: {
      places: {
        says: async () => [],
        planLines: async () => [],
        border: async (...args: unknown[]) => {
          asked.push(args);
          return 'Stay on the shelf Tea.';
        },
      },
    },
    realFerrets: {
      plugins: [
        ferrets,
        plugin('claude-code', Harnesses, 'claude-code', harness),
        plugin('terminals', Runners, 'tmux', new FakeRunner()),
      ] as never,
      fakes: { gate: new FakeGate(), vault: NO_SECRETS },
    },
  });
  const { host } = world;
  try {
    const made = await host.request('POST', '/v1/board/tasks', { body: NEW_TASK, headers: as('owner') });
    const id = made.json<{ task: { id: string } }>().task.id;
    /** A start as the Board makes it: through Ferrets' port, on a person's word. */
    const start = async (folder: string, card?: string) => {
      let done = false;
      const answer = host
        .provided(FerretsPort, 'board')
        .start(
          {
            folder,
            prompt: 'Work.',
            by: 'board',
            ...(card === undefined ? {} : { options: { card } }),
          } as StartRequest,
          PERSON_ORIGIN,
        )
        .finally(() => {
          done = true;
        });
      for (let turn = 0; turn < 2_000 && !done; turn += 1) {
        await host.clock.advance(50);
        await new Promise(resolve => setImmediate(resolve));
      }
      expect(await answer).toMatchObject({ ok: true });
      return harness.launched.at(-1)?.parts.filter(part => 'id' in part && part.id === BORDER_PART);
    };
    expect(await start('/work/a', id)).toEqual([
      { kind: 'instruction', id: BORDER_PART, text: 'Stay on the shelf Tea.' },
    ]);
    expect(asked[0]).toMatchObject([{ kind: 'task', id }, 'work']);
    expect(asked).toHaveLength(1);
    // A start that names no task has none at its launch: nobody is asked, and no such part is there.
    expect(await start('/work/b')).toEqual([]);
    expect(asked).toHaveLength(1);
  } finally {
    await host.stop();
  }
}, 60_000);
