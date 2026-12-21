import { describe, it } from 'bun:test';
import should from 'should';
import type { BoardProjectId, BoardProjectsResponse } from '../../../contract/index.ts';
import { resolveBoardProject } from '../../../cli/lib/project-board.ts';

const ONE = '11111111-1111-4111-8111-111111111111' as BoardProjectId;
const TWO = '22222222-2222-4222-8222-222222222222' as BoardProjectId;
const listing = (current: BoardProjectId | null): BoardProjectsResponse =>
  ({
    current,
    projects: [
      { id: ONE, name: 'Ferretry', path: '/work/ferretry' },
      { id: TWO, name: 'Docs', path: '/work/docs' },
    ],
  }) as unknown as BoardProjectsResponse;

describe('which board a command means', () => {
  it('should take the project named by id or by name, in any case', () => {
    should(resolveBoardProject(TWO, listing(ONE)).name).equal('Docs');
    should(resolveBoardProject(' ferretry ', listing(TWO)).id).equal(ONE);
  });

  it('should take the board of the calling session when none is named', () => {
    should(resolveBoardProject(undefined, listing(TWO)).name).equal('Docs');
  });

  it('should say what to pass when none is named and the session has no board', () => {
    should(() => resolveBoardProject(undefined, listing(null))).throw(
      'say which project: --project <name>; boards: Ferretry, Docs',
    );
  });

  it('should refuse a name no board has, listing the boards there are', () => {
    should(() => resolveBoardProject('nowhere', listing(ONE))).throw('no project "nowhere"; boards: Ferretry, Docs');
  });
});
