import { describe, it } from 'bun:test';
import should from 'should';
import type { FerretWaiting } from '../../../../../contract/index.ts';
import { isOpenWait } from '../../../../../daemon/lib/over/open-wait.ts';

const wait = (more: object = {}) => ({ since: '2026-12-28T09:00:00.000Z', ...more }) as FerretWaiting;

describe('a declared wait that nothing ends', () => {
  it('should be one with no time, no condition and no other ferret', () => {
    should(isOpenWait(wait(), 'lead')).equal(true);
    should(isOpenWait(wait({ until: '2026-12-28T10:00:00.000Z' }), 'lead')).equal(false);
    should(isOpenWait(wait({ condition: 'the build' }), 'lead')).equal(false);
    should(isOpenWait(wait({ peer: 'a-sibling' }), 'lead')).equal(false);
  });

  it('should count a wait for its own lead as one: the lead is the one that waits for it', () => {
    should(isOpenWait(wait({ peer: 'lead' }), 'lead')).equal(true);
    should(isOpenWait(wait({ peer: 'lead', until: '2026-12-28T10:00:00.000Z' }), 'lead')).equal(false);
    should(isOpenWait(wait({ peer: 'lead' }), undefined)).equal(false);
  });
});
