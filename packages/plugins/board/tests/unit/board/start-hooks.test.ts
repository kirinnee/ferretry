import { expect, test } from 'bun:test';
import type { FerretId, FerretStartedPayload } from '@ferretry/core-ferrets/contract';
import { ferretStartedTask, type FerretStartedPorts } from '../../../daemon/lib/board/start-hooks.ts';

/** `ferret.started`: the post-launch bookkeeping, with every collaborator a recording stub. */
const rig = (over: Partial<FerretStartedPorts['tasks']> = {}) => {
  const said: string[] = [];
  const stops: string[] = [];
  const calls: string[] = [];
  const ports: FerretStartedPorts = {
    tasks: {
      startOn: async () => ({ delegation: { id: 'F2' } as never, notes: [] }),
      takeOver: async () => {
        calls.push('takeOver');
        return {};
      },
      open: async () => {
        calls.push('open');
        return { notes: ['made a task'] } as never;
      },
      ...over,
    },
    ferrets: { stop: async (_id: string, _how: string, reason: string) => void stops.push(reason) } as never,
    diagnostics: { warn: m => void said.push(m) },
    info: m => void said.push(m),
  };
  return { ports, said, stops, calls };
};
const started = (over: Partial<FerretStartedPayload> = {}): FerretStartedPayload =>
  ({ ferret: 'child', name: 'wren', role: 'lead', folder: '/w', by: 'owner', ...over }) as FerretStartedPayload;

test('a ferret started with a title of its own names its task by it, never by its callsign', async () => {
  const opened: unknown[] = [];
  const { ports } = rig({ open: async (input: unknown) => (opened.push(input), { notes: [] }) as never });
  await ferretStartedTask(
    {
      ...ports,
      ferrets: { stop: async () => undefined, get: async () => ({ title: 'Slug Length Limit' }) } as never,
    },
    started({ by: 'ferret', parent: 'lead' as FerretId, brief: 'Some of my garden notes have long titles.' }),
  );
  expect(opened).toMatchObject([{ name: 'wren', title: 'Slug Length Limit' }]);
});

test('a start naming a task that can be handed over takes it over, nothing is stopped', async () => {
  const { ports, stops, calls } = rig();
  await ferretStartedTask(ports, started({ card: 'F2' }));
  expect({ stops, calls }).toEqual({ stops: [], calls: ['takeOver'] });
});

test('a start naming a task that cannot be handed over (a race lost after the launch) stops the ferret with the reason', async () => {
  const { ports, stops, said } = rig({ startOn: async () => ({ refusal: 'blocked by F1', notes: [] }) });
  await ferretStartedTask(ports, started({ card: 'F2' }));
  expect({ stops, said }).toEqual({ stops: ['blocked by F1'], said: ['stopping child: blocked by F1'] });
});

test('a refusal with no sentence still names the task', async () => {
  const { ports, stops } = rig({ startOn: async () => ({ notes: [] }) });
  await ferretStartedTask(ports, started({ card: 'F2' }));
  expect(stops).toEqual(['task F2 cannot be handed over']);
});

test('the take-over is handed a stop that goes through Ferrets', async () => {
  const stops: string[] = [];
  const { ports } = rig({
    takeOver: async (_delegation, _ferret, stop) => {
      await stop('lost the race');
      return {};
    },
  });
  await ferretStartedTask(
    { ...ports, ferrets: { stop: async (_i: string, _h: string, r: string) => void stops.push(r) } as never },
    started({ card: 'F2' }),
  );
  expect(stops).toEqual(['lost the race']);
});

test('a start with a brief and no task makes one and tells the notes; a pack start says so', async () => {
  const opened: unknown[] = [];
  const { ports, said } = rig({
    open: async request => {
      opened.push(request);
      return { notes: ['made a task'] } as never;
    },
  });
  await ferretStartedTask(ports, started({ brief: 'do it', by: 'pack', parent: 'lead' as FerretId }));
  await ferretStartedTask(ports, started({ brief: 'do it', by: 'ferret', parent: 'lead' as FerretId }));
  expect(said).toEqual(['child: made a task', 'child: made a task']);
  expect(opened).toEqual([
    { ferret: 'child', name: 'wren', brief: 'do it', parent: 'lead', viaPack: true },
    { ferret: 'child', name: 'wren', brief: 'do it', parent: 'lead' },
  ]);
});

test('the owner’s own start makes no task: the first message may be a question, and the ferret triages what is work', async () => {
  const { ports, calls, said } = rig();
  await ferretStartedTask(ports, started({ brief: 'On which day do we get new fruit?' }));
  expect({ calls, said }).toEqual({ calls: [], said: [] });
  // A task the owner starts a ferret ON is still handed over.
  await ferretStartedTask(ports, started({ brief: 'go', card: 'F2' }));
  expect(calls).toEqual(['takeOver']);
});

test('a seat of a round works on the round’s task and gets none of its own; a task it is handed is still taken over', async () => {
  const { ports, calls, said } = rig();
  await ferretStartedTask(
    ports,
    started({ by: 'loop', brief: 'review it', parent: 'lead' as FerretId, role: 'helper' }),
  );
  expect({ calls, said }).toEqual({ calls: [], said: [] });
  await ferretStartedTask(ports, started({ by: 'loop', brief: 'review it', card: 'F2' }));
  expect(calls).toEqual(['takeOver']);
});

test("Board's own start, a daemon worker and a start with no brief make no task", async () => {
  const { ports, calls, said } = rig();
  await ferretStartedTask(ports, started({ by: 'board', card: 'F2' }));
  await ferretStartedTask(ports, started({ label: 'ferretry-learning', brief: 'mine' }));
  await ferretStartedTask(ports, started());
  expect({ calls, said }).toEqual({ calls: [], said: [] });
});

test('a failure while handing over is said, never thrown', async () => {
  const { ports, said } = rig({
    startOn: async () => {
      throw new Error('board unreadable');
    },
  });
  await ferretStartedTask(ports, started({ card: 'F2' }));
  expect(said).toEqual(['the task of child could not be made: Error: board unreadable']);
});
