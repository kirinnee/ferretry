import { expect, test } from 'bun:test';
import type { FerretStartedPayload } from '@ferretry/core-ferrets/contract';
import { ferretStartedTask } from '../../../daemon/lib/board/start-hooks.ts';

const SENTENCE =
  '&F1 is the owner’s own ask, so it is triaged before a helper starts on it: run `fy task triage &F1 …`';

const rig = (tasks: object) => {
  const told: { ferret: string; message: string; key: string }[] = [];
  const ports = {
    tasks: tasks as never,
    ferrets: { stop: async () => undefined } as never,
    diagnostics: { warn: () => undefined },
    info: () => undefined,
    tell: async (ferret: string, message: string, key: string) => void told.push({ ferret, message, key }),
  };
  return { ports, told };
};

const started = (over: Partial<FerretStartedPayload>): FerretStartedPayload =>
  ({ ferret: 'worker', name: 'Footer', by: 'owner', ...over }) as never;

test('a start that makes a task of his ask: the ferret is TOLD to triage it first (what the ferret receives, not only the log)', async () => {
  const { ports, told } = rig({ open: async () => ({ notes: [SENTENCE], triage: SENTENCE }) });

  await ferretStartedTask(ports, started({ by: 'pack', brief: 'Fix the footer link' }));

  expect(told).toEqual([{ ferret: 'worker', message: SENTENCE, key: 'triage-worker' }]);
});

test('fy start --task by the owner on his ask: the ferret is told through the hand-over result', async () => {
  const { ports, told } = rig({
    startOn: async () => ({ delegation: { id: 'F1' }, notes: [] }),
    takeOver: async () => ({ opened: { notes: [SENTENCE], triage: SENTENCE } }),
  });

  await ferretStartedTask(ports, started({ card: 'F1' as never }));

  expect(told.map(each => each.message)).toEqual([SENTENCE]);
});

test('a start whose task is quick-started or the ferret’s own says nothing', async () => {
  const { ports, told } = rig({ open: async () => ({ notes: [] }) });

  await ferretStartedTask(ports, started({ by: 'pack', brief: 'Survey the agenda' }));

  expect(told).toEqual([]);
});
