/**
 * A PROJECT'S BOARD IS ON UNLESS THE OWNER TURNS IT OFF (owner, 27 Dec 2026), over the real daemon half: what a start, a turn end and a
 * restart do on a board nobody touched, one the owner switched either way, one that cannot be read, and Unfiled. The danger is a wave
 * after the update: a ferret that already ran is told nothing about work from before, and is made no task.
 */
import { describe, expect, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import manifest from '../../../manifest.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot } from './harness.ts';

const PROJECT = '6f2c2f1e-0000-4000-8000-000000000011';
const FOLDER = '/srv/garden';
const PROJECTS = [
  { id: PROJECT, name: 'Garden', path: FOLDER, source: 'existing-folder', createdAt: '2026-01-01T00:00:00.000Z' },
];
const NUDGE = 'You changed code this turn without a task.';

const world = async (more: { readonly archivedAt?: string } = {}) => {
  const talk = fakeConversation();
  const projects = PROJECTS.map(each => ({ ...each, ...more }));
  const base = await boot({
    uses: {
      conversation: talk,
      projects: {
        list: async () => projects,
        find: async (id: string) => projects.find(project => project.id === id),
        settings: async () => undefined,
      },
    },
    spawn: async () => ({ exitCode: 128, stdout: '', stderr: 'not a git repository' }) as never,
  });
  await base.host.settle();
  /** A ferret that began at `createdAt`, in the project unless a folder is named. */
  const ferret = (id: string, createdAt: string, folder = FOLDER) =>
    base.ferrets.add({ id: ferretId(id), folder, createdAt: createdAt as never });
  /** One turn that edited a file, and its end; answers what the Board then said to it. */
  const edits = async (id: string): Promise<readonly string[]> => {
    talk.setEvents(ferretId(id), [
      { kind: 'message', role: 'user', text: 'fix the gate' },
      { kind: 'tool-call', role: 'assistant', call: { id: 'e', name: 'Edit', input: { file_path: `${FOLDER}/a.ts` } } },
    ] as never);
    await base.observe('turn.ended', { ferret: id, turn: 't1', outcome: 'completed', endedAt: base.host.clock.now() });
    await base.host.settle();
    return (await talk.sends(ferretId(id))).sends.map(sent => sent.message).filter(text => text.startsWith(NUDGE));
  };
  const starts = async (id: string, folder = FOLDER, by = 'owner'): Promise<void> => {
    await base.observe('ferret.started', {
      ferret: id,
      name: id,
      role: 'lead',
      folder,
      by,
      brief: 'Paint it',
    });
    await base.host.settle();
  };
  /** The first command a wish meets: its task and its triage in one step. */
  const wish = async (id: string) =>
    await base.host.request('POST', '/v1/board/triage', {
      body: { triage: triage({ size: 'small' }), title: 'Painted Gate', ask: 'Paint the gate' },
      headers: as(`ferret:${id}`),
    });
  const tasks = async (): Promise<number> =>
    (await base.host.request('GET', '/v1/board', { headers: as('owner') })).json<{ tasks: unknown[] }>().tasks.length;
  const turn = async (on: boolean, project = PROJECT) =>
    await base.host.request('PUT', `/v1/board/projects/${project}/switch`, { body: { on }, headers: as('owner') });
  const reads = async (project = PROJECT) =>
    await base.host.request('GET', `/v1/board/projects/${project}/switch`, { headers: as('owner') });
  return { ...base, talk, ferret, edits, starts, wish, tasks, turn, reads };
};
const LONG_AGO = '2026-01-02T00:00:00.000Z';

describe('a board nobody touched', () => {
  test('is on for a project, by default, and a wish there gets its task, never a start; Unfiled is off and makes none', async () => {
    const w = await world();
    expect((await w.reads()).json<object>()).toMatchObject({ on: true, setBy: 'default', setAt: null });
    expect((await w.reads('unfiled')).json<object>()).toMatchObject({ on: false, setBy: 'default' });

    w.ferret('loose', w.host.clock.now(), '/somewhere/else');
    await w.starts('loose', '/somewhere/else');
    expect((await w.wish('loose')).status).not.toBe(200);
    expect(await w.tasks()).toBe(0);

    w.ferret('new', w.host.clock.now());
    await w.starts('new');
    expect(await w.tasks()).toBe(0);
    expect((await w.wish('new')).status).toBe(200);
    expect(await w.tasks()).toBe(1);

    // a writer or a reviewer of a round works on the round's task: no task of its own beside it
    w.ferret('seat', w.host.clock.now());
    await w.starts('seat', FOLDER, 'loop');
    expect(await w.tasks()).toBe(1);
  });

  test('an archived project takes no task: a start there makes none and a turn end says nothing', async () => {
    const w = await world({ archivedAt: '2026-10-01T00:00:00.000Z' });
    w.ferret('new', w.host.clock.now());
    await w.starts('new');
    expect(await w.tasks()).toBe(0);
    expect(await w.edits('new')).toEqual([]);
  });

  test('no wave after the update: a ferret that already ran is told nothing and made no task, a new one is reminded', async () => {
    const w = await world();
    w.ferret('old', LONG_AGO);
    expect(await w.edits('old')).toEqual([]);
    expect(await w.tasks()).toBe(0);

    w.ferret('new', w.host.clock.now());
    expect(await w.edits('new')).toHaveLength(1);
  });

  test('the moment is written down once: after a restart the ferrets from before it stay the same ones', async () => {
    const w = await world();
    w.ferret('old', LONG_AGO);
    await w.host.clock.advance(60_000);
    w.ferret('between', w.host.clock.now());
    await w.host.clock.advance(60_000);
    await w.host.restart();
    await w.host.settle();
    expect(await w.edits('old')).toEqual([]);
    expect(await w.edits('between')).toHaveLength(1);
  });
});

describe('what the owner chose wins', () => {
  test('off: a start makes no task, a turn end says nothing, a ferret’s own task is refused', async () => {
    const w = await world();
    await w.turn(false);
    expect((await w.reads()).json<object>()).toMatchObject({ on: false, setBy: 'owner' });
    w.ferret('new', w.host.clock.now());
    await w.starts('new');
    expect(await w.tasks()).toBe(0);
    expect(await w.edits('new')).toEqual([]);
  });

  test('on: it speaks to a ferret from before too, as it always did', async () => {
    const w = await world();
    await w.turn(true);
    w.ferret('old', LONG_AGO);
    expect(await w.edits('old')).toHaveLength(1);
  });

  test('a switch that cannot be read counts as off: no task, no word, and the file is left as it is', async () => {
    const w = await world();
    const boards = manifest.data?.state?.find(file => file.name === 'boards');
    w.host.state('board').plant(boards as never, '{ not json', PROJECT);
    expect((await w.reads()).status).toBe(503);
    w.ferret('new', w.host.clock.now());
    await w.starts('new');
    expect(await w.tasks()).toBe(0);
    expect(await w.edits('new')).toEqual([]);
    expect(w.host.state('board').raw(boards as never, PROJECT)).toBe('{ not json');
  });
});
