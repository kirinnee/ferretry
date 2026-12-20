import { describe, expect, test } from 'bun:test';
import type { ProjectNeeds } from '../../../contract/index.ts';
import { type NeedAddresses, boardNeed } from '../../../app/lib/project-needs.ts';

const TO: NeedAddresses = {
  task: (id: string) => `/task/${id}`,
  ask: (ferret: string, id: string) => `/ask/${ferret}/${id}`,
  agenda: '/agenda',
  lane: (lane: string | undefined) => `/lane${lane === undefined ? '' : `/${lane}`}`,
};
const NO_AGENDA: NeedAddresses = { ...TO, ask: () => undefined, agenda: undefined };

const needs = (over: Partial<ProjectNeeds>): ProjectNeeds => ({
  projectId: '00000000-0000-4000-8000-000000000001' as never,
  tasks: { count: 0 },
  asks: { count: 0 },
  ...over,
});

describe('the strip’s reading of the daemon’s count of what waits on the owner', () => {
  test('loading is loading, and a refusal is hidden whatever was known before (it is not a failure)', () => {
    expect(boardNeed({ status: 'loading' }, TO)).toEqual({ state: 'loading' });
    expect(boardNeed({ status: 'refused' }, TO)).toEqual({ state: 'hidden' });
  });

  test('adds the tasks and the asks the daemon counted, and a zero is a real answer', () => {
    expect(
      boardNeed(
        { status: 'ready', needs: needs({ tasks: { count: 120, lane: 'tested' as never }, asks: { count: 3 } }) },
        TO,
      ),
    ).toEqual({ state: 'ready', need: { count: 123, to: '/agenda' } });
    expect(boardNeed({ status: 'ready', needs: needs({}) }, TO)).toEqual({
      state: 'ready',
      need: { count: 0, to: '/lane' },
    });
  });

  test('a tap goes to the one task, the one ask, the Agenda, or the lane that holds the tasks', () => {
    const read = (over: Partial<ProjectNeeds>) => boardNeed({ status: 'ready', needs: needs(over) }, TO);
    expect(read({ tasks: { count: 1, only: 'F7' as never, lane: 'tested' as never } })).toMatchObject({
      need: { count: 1, to: '/task/F7' },
    });
    expect(read({ asks: { count: 1, only: { ferret: 'f1' as never, id: 'A2' as never } } })).toMatchObject({
      need: { count: 1, to: '/ask/f1/A2' },
    });
    expect(read({ tasks: { count: 2, lane: 'tested' as never } })).toMatchObject({ need: { to: '/lane/tested' } });
    expect(read({ tasks: { count: 1, only: 'F7' as never }, asks: { count: 1 } })).toMatchObject({
      need: { count: 2, to: '/agenda' },
    });
  });

  test('asks left out (a ferret caller) count and link the tasks alone', () => {
    expect(
      boardNeed({ status: 'ready', needs: needs({ tasks: { count: 1, only: 'F7' as never }, asks: null }) }, TO),
    ).toEqual({ state: 'ready', need: { count: 1, to: '/task/F7' } });
  });

  test('with no Agenda to open them on, the asks are not counted and the tasks alone are linked', () => {
    const read = boardNeed(
      {
        status: 'ready',
        needs: needs({
          tasks: { count: 1, only: 'F7' as never, lane: 'tested' as never },
          asks: { count: 1, only: { ferret: 'f1' as never, id: 'A2' as never } },
        }),
      },
      NO_AGENDA,
    );
    expect(read).toEqual({ state: 'ready', need: { count: 1, to: '/task/F7' } });
  });

  test('a failed read keeps the last count it knew beside it, and says nothing of one it never had', () => {
    expect(boardNeed({ status: 'failed' }, TO)).toEqual({ state: 'failed' });
    expect(boardNeed({ status: 'failed', last: needs({ tasks: { count: 2, lane: 'tested' as never } }) }, TO)).toEqual({
      state: 'failed',
      last: { count: 2, to: '/lane/tested' },
    });
  });
});
