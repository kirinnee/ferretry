import { describe, it } from 'bun:test';
import should from 'should';
import type { BoardProjectId } from '../../../contract/index.ts';
import {
  BOARD_SWITCH_UNAVAILABLE_MESSAGE,
  BoardSwitchUnavailableError,
  ProjectBoardService,
} from '../../../daemon/lib/projects/index.ts';
import { DOCS_ID, FERRETRY_ID, project } from './support.ts';

describe('ProjectBoardService', () => {
  const service = new ProjectBoardService(
    {
      projects: async () => [project(FERRETRY_ID, '/work/ferretry'), project(DOCS_ID, '/work/docs')],
      repoOrder: async id => (id === FERRETRY_ID ? ['acme/iron', 'acme/xenon'] : []),
    },
    {
      projectOf: async ferret => (ferret === 'worker' ? (FERRETRY_ID as BoardProjectId) : (DOCS_ID as BoardProjectId)),
    },
  );

  it('should name the board a ferret works on', async () => {
    should(await service.projectOf('worker')).equal(FERRETRY_ID);
  });

  it('should give the order a project’s repos merge in, first merging first', async () => {
    should(await service.repoOrder(FERRETRY_ID as BoardProjectId)).eql(['acme/iron', 'acme/xenon']);
    should(await service.repoOrder(DOCS_ID as BoardProjectId)).eql([]);
  });
});

describe('the board switch refusal', () => {
  it('should carry the fixed message and code, and keep the diagnosis to itself', () => {
    const error = new BoardSwitchUnavailableError('/state/board-switch.json: unreadable');
    should(error).be.instanceOf(Error);
    should(error.message).equal(BOARD_SWITCH_UNAVAILABLE_MESSAGE);
    should(error.name).equal('BoardSwitchUnavailableError');
    should(error.code).equal('unavailable');
    should(error.detail).equal('/state/board-switch.json: unreadable');
  });
});
