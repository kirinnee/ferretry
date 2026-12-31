import { describe, it } from 'bun:test';
import should from 'should';
import {
  leadGoneFrom,
  leadNoticeMessage,
  leadOf,
  leadsAbove,
  lineIsCut,
  type WardenSessionView,
} from '../../daemon/lib/index.ts';
import { session } from './sweep-harness.ts';

/** Who is told instead of the owner: the first live ancestor, one level at a time. */

type Spec = {
  readonly id: string;
  readonly parent?: string;
  readonly status?: 'running' | 'stopped' | 'completed';
  readonly mode?: 'auto' | 'interactive';
};

const fleetOf = (...specs: readonly Spec[]): ReadonlyMap<string, WardenSessionView> =>
  new Map(
    specs.map(spec => {
      const base = session({ id: spec.id, status: spec.status ?? 'running', mode: spec.mode ?? 'auto' });
      return [
        spec.id,
        { ...base, config: { ...base.config, ...(spec.parent === undefined ? {} : { parent: spec.parent }) } },
      ];
    }),
  );

describe('leadOf', () => {
  it('should be the parent while it is alive', () => {
    should(leadOf('child', fleetOf({ id: 'child', parent: 'boss' }, { id: 'boss' }))).equal('boss');
  });

  it('should be the parent’s own lead when the parent has finished', () => {
    const fleet = fleetOf(
      { id: 'child', parent: 'boss' },
      { id: 'boss', parent: 'top', status: 'stopped' },
      { id: 'top' },
    );
    should(leadOf('child', fleet)).equal('top');
  });

  it('should skip every finished generation, nearest first', () => {
    const fleet = fleetOf(
      { id: 'child', parent: 'a' },
      { id: 'a', parent: 'b', status: 'completed' },
      { id: 'b', parent: 'c', status: 'stopped' },
      { id: 'c' },
    );
    should(leadOf('child', fleet)).equal('c');
  });

  it('should be nobody for a top-level ferret: its lead is the owner', () => {
    should(leadOf('child', fleetOf({ id: 'child' }))).be.undefined();
  });

  it('should be nobody for a ferret the fleet does not know', () => {
    should(leadOf('ghost', fleetOf({ id: 'child' }))).be.undefined();
  });

  it('should be nobody when the parent is gone from the records, because its own lead cannot be known', () => {
    should(leadOf('child', fleetOf({ id: 'child', parent: 'pruned' }))).be.undefined();
  });

  it('should be nobody when every ancestor has finished and the line ends at the owner', () => {
    const fleet = fleetOf({ id: 'child', parent: 'boss' }, { id: 'boss', status: 'stopped' });
    should(leadOf('child', fleet)).be.undefined();
  });

  it('should be a lead the owner chats with, like any other', () => {
    const fleet = fleetOf({ id: 'child', parent: 'chat' }, { id: 'chat', mode: 'interactive' });
    should(leadOf('child', fleet)).equal('chat');
  });

  it('should stop at a loop in the records instead of spinning', () => {
    const fleet = fleetOf({ id: 'a', parent: 'b', status: 'stopped' }, { id: 'b', parent: 'a', status: 'stopped' });
    should(leadOf('a', fleet)).be.undefined();
  });

  it('should stop at a ferret that names itself', () => {
    should(leadOf('a', fleetOf({ id: 'a', parent: 'a' }))).be.undefined();
  });

  it('should stop after the most generations a real lineage has', () => {
    const specs: Spec[] = [{ id: 'g0', parent: 'g1' }];
    for (let index = 1; index <= 20; index += 1)
      specs.push({ id: `g${String(index)}`, parent: `g${String(index + 1)}`, status: 'stopped' });
    should(leadOf('g0', fleetOf(...specs))).be.undefined();
  });
});

describe('lineIsCut', () => {
  it('should say whether the line ends at a ferret nobody leads, or at a record that is not there', () => {
    const fleet = fleetOf(
      { id: 'child', parent: 'a' },
      { id: 'a', parent: 'gone' },
      { id: 'kid', parent: 'top' },
      { id: 'top' },
    );
    should(['child', 'gone', 'kid', 'top'].map(id => lineIsCut(id, fleet))).eql([true, true, false, false]);
  });
});

describe('leadsAbove', () => {
  it('should be every live lead, nearest first, without the finished ones', () => {
    const fleet = fleetOf(
      { id: 'child', parent: 'a' },
      { id: 'a', parent: 'b', mode: 'interactive' },
      { id: 'b', parent: 'c', status: 'completed' },
      { id: 'c' },
    );
    should(leadsAbove('child', fleet)).eql(['a', 'c']);
    should(leadsAbove('c', fleet)).eql([]);
  });

  it('should name each once and never the ferret itself in a loop of the records', () => {
    const fleet = fleetOf({ id: 'a', parent: 'b' }, { id: 'b', parent: 'a' }, { id: 'under', parent: 'a' });
    should(leadsAbove('a', fleet)).eql(['b']);
    should(leadsAbove('under', fleet)).eql(['a', 'b']);
  });
});

describe('leadGoneFrom', () => {
  it('should say a lead is gone when it has finished or is no longer in the records, and not while it runs', () => {
    const fleet = [...fleetOf({ id: 'live' }, { id: 'done', status: 'stopped' }).values()];
    const gone = leadGoneFrom(fleet);

    should(gone('live')).be.false();
    should(gone('done')).be.true();
    should(gone('pruned')).be.true();
  });
});

describe('leadNoticeMessage', () => {
  it('should name the ferret, flatten the line and say nothing is asked of the owner', () => {
    const message = leadNoticeMessage('annabeth', 'ses-1', 'a message\n sits   unsent');
    should(message).startWith('Warden notice about your ferret annabeth (ses-1): a message sits unsent ');
    should(message).containEql('did not raise this with the owner');
    should(message).containEql('No reply is needed.');
  });
});
