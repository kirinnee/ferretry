import { describe, it } from 'bun:test';
import should from 'should';
import { AsksController } from '../../../cli/lib/controller.ts';
import { agentItem, CapturingOutput, RecordingAgendaGateway, SESSION, snapshot } from './fixtures.ts';

const BRIEF = { premise: ['A ferret needs the owner.'], context: ['The work waits on this answer.'] };
const board = snapshot([agentItem('A2', 'pick a cluster')]);

function build() {
  const gateway = new RecordingAgendaGateway(board, board);
  return { gateway, controller: new AsksController(gateway, new CapturingOutput(), SESSION) };
}

describe('fy agenda add, a different question than the near open one', () => {
  it('should refuse --new with no reason, by name, before anything is sent', async () => {
    const { controller, gateway } = build();

    await should(
      controller.add(['pick', 'a', 'cluster'], { ...BRIEF, title: 'Pick a cluster', newItem: true }),
    ).be.rejectedWith('--new needs --reason "<why this is a different question>"');

    should(gateway.applied).deepEqual([]);
  });

  it('should refuse a blank reason the same way', async () => {
    const { controller, gateway } = build();

    await should(
      controller.add(['pick', 'a', 'cluster'], { ...BRIEF, title: 'Pick a cluster', newItem: true, reason: '   ' }),
    ).be.rejectedWith(/--new needs --reason/u);

    should(gateway.applied).deepEqual([]);
  });

  it('should refuse a reason without --new', async () => {
    const { controller, gateway } = build();

    await should(
      controller.add(['pick', 'a', 'cluster'], { ...BRIEF, title: 'Pick a cluster', reason: 'because' }),
    ).be.rejectedWith('--reason goes with --new');

    should(gateway.applied).deepEqual([]);
  });
});
