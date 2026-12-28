import { describe, it } from 'bun:test';
import should from 'should';
import { z } from 'zod';
import { askedAtNote, factsFromHistory, movedOnNote, namedOnNote, putOnNote } from '../../../contract/index.ts';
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
import { withHistory } from '../../support/board.ts';
import { boardTask, MACHINE } from './support.ts';

const here = (machineId: string | undefined): boolean => machineId === undefined || machineId === MACHINE;

describe('a card as rows', () => {
  it('should split into a card row without history and join back to the same card', () => {
    // Arrange
    const task = boardTask({ id: 'F7', order: 3, assignee: 'helper', parent: { id: 'F2' } });

    // Act
    const row = cardRow(task, here);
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
      lane: 'new',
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
    should(cardRow(boardTask(), here).ord_key).equal(UNORDERED);
    should(cardRow(boardTask(), here).category).equal('backlog');
    should(idKey('F2') < idKey('F10')).equal(true);
    should(idKey('B99') < idKey('F1')).equal(true);
  });

  it('should leave a parent on another machine out of the parent column', () => {
    // Arrange / Act
    const row = cardRow(boardTask({ parent: { id: 'F2', machineId: 'elsewhere' } }), here);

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

  it('should keep the two moments in rows of their own, and nothing of them in the body: the program before reads it strictly', () => {
    // Arrange
    const at = '2026-10-30T10:02:00.000Z';
    const line = (seq: number, text: string) => ({ seq, at, type: 'note', text, actor: { kind: 'daemon' } });
    const task = withHistory(boardTask(), [
      ...boardTask().history,
      line(2, askedAtNote('2026-10-30T10:01:00.000Z')),
      line(3, putOnNote('#T7')),
    ] as never);
    const before = z.strictObject({
      unfiledOnPurpose: z.boolean(),
      claims: z.unknown().optional(),
      released: z.unknown().optional(),
      claimWaits: z.unknown().optional(),
    });

    // Act
    const { body } = cardRow(task, here);
    const links = linkRows(task, here).map(([, kind, ref, state, state_at]) => ({ kind, ref, state, state_at }));
    const read = joinTask(task.id, body, [JSON.stringify(task.history[0])], links);

    // Assert
    should(links).eql([
      { kind: 'asked-at', ref: '', state: null, state_at: '2026-10-30T10:01:00.000Z' },
      { kind: 'topic-at', ref: '', state: null, state_at: at },
    ]);
    should(before.parse(JSON.parse(body).facts)).eql({ unfiledOnPurpose: false });
    should(read.ok && [read.task.facts?.askedAt, read.task.facts?.topicAt]).eql(['2026-10-30T10:01:00.000Z', at]);
  });

  it('should keep beside the moment that the owner named the topic, and end it with a move', () => {
    const note = (seq: number, text: string) => ({
      ...{
        seq,
        at: `2026-10-30T10:0${String(seq)}:00.000Z`,
        actor: { kind: 'daemon' as const },
        type: 'note' as const,
        text,
      },
    });
    const facts = (...texts: string[]) => factsFromHistory(texts.map((text, at) => note(at + 2, text)) as never);
    const named = facts(namedOnNote('#T20'));
    should(named.topicNamed).equal(true);
    const task = { ...boardTask(), facts: named };
    const links = linkRows(task, here).map(([, kind, ref, state, state_at]) => ({ kind, ref, state, state_at }));
    should(links).containDeep([{ kind: 'topic-at', state: 'named', state_at: '2026-10-30T10:02:00.000Z' }]);
    const { body } = cardRow(task, here);
    should(JSON.parse(body).facts).not.have.property('topicNamed');
    const read = joinTask(task.id, body, [JSON.stringify(task.history[0])], links);
    should(read.ok && read.task.facts?.topicNamed).equal(true);
    should(facts(namedOnNote('#T20'), movedOnNote('#T3'))).not.have.property('topicNamed');
    should(facts(putOnNote('#T20'))).not.have.property('topicNamed');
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
    const another = joinTask('F2', cardRow(boardTask({ id: 'F1' }), here).body, [
      JSON.stringify(boardTask().history[0]),
    ]);

    // Assert
    should(broken.ok).equal(false);
    should(another.ok).equal(false);
  });
});
