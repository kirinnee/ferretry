import { describe, expect, it } from 'bun:test';
import {
  type TaskActionRequestInput,
  type TaskCreateRequestInput,
  boardErr,
  boardOk,
} from '../../../contract/index.ts';

import { createBoardActions } from '../../../app/lib/board-actions.ts';
import { boardTask, laptop, workstation } from './board-support.ts';

const harness = (paired = [laptop]) => {
  const sent: { daemonId: string; id: string; request: TaskActionRequestInput }[] = [];
  const created: { daemonId: string; request: TaskCreateRequestInput }[] = [];
  const started: { daemonId: string; id: string; key: string | undefined }[] = [];
  let refuse = false;
  const actions = createBoardActions({
    store: {
      act: async (machine, id, request) => {
        sent.push({ daemonId: machine.daemonId, id, request });
        return refuse
          ? boardErr({ status: 409, message: 'no', boardCode: 'forbidden' as const })
          : boardOk(boardTask(id));
      },
      start: async (machine, id, key) => {
        started.push({ daemonId: machine.daemonId, id, key });
        return refuse
          ? boardErr({ status: 404, message: 'the card was closed', boardCode: 'not-found' as const })
          : boardOk({ card: id, ferret: 'worker', started: true });
      },
      create: async (machine, request) => {
        created.push({ daemonId: machine.daemonId, request });
        return refuse
          ? boardErr({ status: 409, message: 'no', boardCode: 'forbidden' as const })
          : boardOk(boardTask('F9'));
      },
    },
    connection: daemonId => paired.find(machine => machine.daemonId === daemonId),
  });
  return {
    actions,
    sent,
    created,
    started,
    refuse: (value: boolean) => {
      refuse = value;
    },
  };
};

describe('the other verbs', () => {
  const task1 = { daemonId: laptop.daemonId, id: 'F1' };

  it('send the request each one names, to the card’s machine', async () => {
    const { actions, sent } = harness();
    await actions.depend(task1, { task: { daemonId: laptop.daemonId, id: 'F2' } as never, until: 'merged' as never });
    await actions.depend(task1, {
      task: { daemonId: laptop.daemonId, id: 'F3' } as never,
      until: 'merged' as never,
      overrideReason: 'urgent',
    });
    await actions.undepend(task1, { daemonId: laptop.daemonId, id: 'F2' } as never, 'no longer needed');
    await actions.note(task1, 'a note');
    await actions.link(task1, { pr: 12 } as never);
    await actions.drop(task1, 'obsolete');
    await actions.editField(task1, { title: 'New title' });
    await actions.reparent(task1, { id: 'F9' } as never, 'wrong parent');
    await actions.reparent(task1, null);
    expect(sent.map(entry => entry.request.action)).toEqual([
      'depend',
      'depend',
      'undepend',
      'note',
      'link',
      'drop',
      'edit',
      'reparent',
      'reparent',
    ]);
    expect(sent[7]?.request).toMatchObject({ parent: { id: 'F9' }, reason: 'wrong parent' });
    expect(sent[8]?.request).toMatchObject({ parent: null });
    expect(sent[8]?.request).not.toHaveProperty('reason');
    expect(sent[1]?.request).toMatchObject({ override: { reason: 'urgent' } });
    expect(sent[2]?.request).toMatchObject({ action: 'undepend', reason: 'no longer needed' });
    expect(sent[0]?.request).not.toHaveProperty('override');
    expect(sent.every(entry => entry.daemonId === laptop.daemonId && entry.id === 'F1')).toBe(true);
  });

  it('hand the daemon’s refusal back as a value', async () => {
    const { actions, refuse } = harness();
    refuse(true);
    const answer = await actions.drop(task1, 'x');
    expect(!answer.ok && answer.error.boardCode).toBe('forbidden');
  });
});

describe('start', () => {
  const task1 = { daemonId: laptop.daemonId, id: 'F1' };

  it('starts a new ferret on the card, on the machine it names', async () => {
    const { actions, started } = harness();
    const answer = await actions.start(task1, 'click-1');
    expect(answer.ok && answer.value).toEqual({ card: 'F1', ferret: 'worker', started: true });
    expect(started).toEqual([{ daemonId: laptop.daemonId, id: 'F1', key: 'click-1' }]);
  });

  it('hands the daemon’s refusal back as a value, and an unpaired machine as such', async () => {
    const { actions, refuse } = harness();
    refuse(true);
    const answer = await actions.start(task1);
    expect(!answer.ok && answer.error).toEqual({ status: 404, message: 'the card was closed', boardCode: 'not-found' });
    const gone = await actions.start({ daemonId: workstation.daemonId, id: 'F1' });
    expect(!gone.ok && gone.error.boardCode).toBe('no-machine');
  });
});

describe('create', () => {
  const request = { kind: 'feature', title: 'Try it', ask: { text: 'do it', source: 'owner (board)' } } as never;

  it('opens the card on the machine it names', async () => {
    const { actions, created } = harness();
    const answer = await actions.create(laptop.daemonId, request);
    expect(answer.ok && answer.value.id).toBe('F9');
    expect(created).toEqual([{ daemonId: laptop.daemonId, request }]);
  });

  it('hands the daemon’s refusal back, and an unpaired machine as such', async () => {
    const { actions, refuse, created } = harness();
    refuse(true);
    const refused = await actions.create(laptop.daemonId, request);
    expect(!refused.ok && refused.error.boardCode).toBe('forbidden');
    const gone = await actions.create(workstation.daemonId, request);
    expect(!gone.ok && gone.error.boardCode).toBe('no-machine');
    expect(created).toHaveLength(1);
  });
});
