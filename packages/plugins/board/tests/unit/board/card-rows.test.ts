import { describe, it } from 'bun:test';
import should from 'should';
import {
  CARD_COLUMNS,
  cardParams,
  cardRow,
  clipBytes,
  eventParams,
  idKey,
  joinTask,
  linkRows,
  UNORDERED,
} from '../../../daemon/adapters/store/card-rows.ts';
import { boardTask, MACHINE } from './support.ts';

const here = (machineId: string | undefined): boolean => machineId === undefined || machineId === MACHINE;

describe('a card as rows', () => {
  it('should split into a card row without history and join back to the same card', () => {
    // Arrange
    const task = boardTask({ id: 'F7', order: 3, assignee: 'helper', parent: { id: 'F2' } });

    // Act
    const row = cardRow(task, 'backlog', here);
    const joined = joinTask(
      'F7',
      row.body,
      task.history.map(event => eventParams('F7', event)[7] as string),
    );

    // Assert
    should(JSON.parse(row.body)).not.have.property('history');
    should(row).containEql({
      id: 'F7',
      idk: 'F000000007',
      category: 'backlog',
      lane: 'todo',
      ord_key: 3,
      parent: 'F2',
      ferret: 'helper',
      dropped: 0,
      closed_at: null,
    });
    should(cardParams(row)).have.length(CARD_COLUMNS.length);
    should(joined.ok && joined.task).eql(task);
  });

  it('should sort an unordered card last and a card by its number, not its text', () => {
    // Arrange / Act / Assert
    should(cardRow(boardTask(), undefined, here).ord_key).equal(UNORDERED);
    should(cardRow(boardTask(), undefined, here).category).equal(null);
    should(idKey('F2') < idKey('F10')).equal(true);
    should(idKey('B99') < idKey('F1')).equal(true);
  });

  it('should leave a parent on another machine out of the parent column', () => {
    // Arrange / Act
    const row = cardRow(boardTask({ parent: { id: 'F2', machineId: 'elsewhere' } }), 'backlog', here);

    // Assert
    should(row.parent).equal(null);
  });

  it('should write one row per link, dependency edge and file claim', () => {
    // Arrange
    const task = boardTask({
      files: ['a.ts'],
      links: { prs: [], branch: 'feat/x', commits: ['abc'], docs: ['d.md'] },
      dependsOn: [
        { task: { id: 'F3' }, until: 'shipped' },
        { task: { id: 'F4', machineId: 'elsewhere' }, until: 'shipped' },
      ],
    });

    // Act
    const rows = linkRows(task, here).map(([, kind, ref]) => `${kind}:${ref}`);

    // Assert
    should(rows).eql(['branch:feat/x', 'commit:abc', 'doc:d.md', 'depends:F3', 'file:a.ts']);
  });

  it('should keep the first 4 KiB of an event text, whole characters only', () => {
    // Arrange
    const long = 'é'.repeat(5000);
    const [, , , , , , text, data] = eventParams('F1', {
      seq: 2,
      at: boardTask().createdAt,
      actor: boardTask().createdBy,
      type: 'note',
      text: long,
    });

    // Act / Assert
    should(Buffer.byteLength(text as string, 'utf8')).be.belowOrEqual(4096);
    should(JSON.parse(data as string).text).equal(long);
    should(clipBytes('abc', 2)).equal('ab');
    should(clipBytes('a😀', 2)).equal('a');
  });

  it('should name a stored card that does not parse instead of throwing', () => {
    // Arrange / Act
    const broken = joinTask('F1', '{ no', []);
    const another = joinTask('F2', cardRow(boardTask({ id: 'F1' }), undefined, here).body, [
      JSON.stringify(boardTask().history[0]),
    ]);

    // Assert
    should(broken.ok).equal(false);
    should(another.ok).equal(false);
  });
});
