/** The tasks on a topic and on what was joined into it, read from the board's store: a read that fails is told, so the caller keeps what it had. */
import { describe, it } from 'bun:test';
import should from 'should';
import { TopicTreeRows } from '../../../daemon/adapters/store/topic-tree.ts';

describe('the tasks on a topic and the topics joined into it', () => {
  it('should throw when the board cannot answer, naming the topics', async () => {
    const failing = new TopicTreeRows({ read: async () => ({ ok: false, error: { kind: 'timeout' } }) as never });
    await should(failing.idsOn(['A7', 'A9'], 5)).rejectedWith(/the tasks on A7, A9 could not be read/u);
  });
});
