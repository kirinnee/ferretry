import { afterAll, beforeAll, expect, test } from 'bun:test';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const NOW = () => new Date().toISOString();
let rig: AsksRig;
let topics: TopicsService;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
  });
});
afterAll(async () => await rig.dispose());

const input = (key: string, title = 'Approvals') => ({ key, title, premise: 'Where approvals are asked.' });

test('a standing topic is made once per key and the same topic comes back, never a second', async () => {
  const first = await topics.standingTopic('board', input('board.approvals:p1'));
  const again = await topics.standingTopic('board', input('board.approvals:p1', 'Another title'));
  const other = await topics.standingTopic('board', input('board.approvals:p2'));

  expect(again).toBe(first);
  expect(other).not.toBe(first);
  const read = await topics.readTopic(first, { existing: false });
  expect(read?.state).toBe('open');
  expect(read?.topic.title).toBe('Approvals');
});

test('a standing topic is its caller’s: another caller with the same key makes its own', async () => {
  const mine = await topics.standingTopic('board', input('shared-key'));
  const theirs = await topics.standingTopic('other', input('shared-key'));

  expect(theirs).not.toBe(mine);
});
