import { describe, it } from 'bun:test';
import { err, ok } from '@ferretry/std';
import should from 'should';
import { answersOf, untriedStore } from '../../../daemon/adapters/credentials/untried-logins.ts';

function memoryState(refuse = false) {
  let held: unknown;
  return {
    read: async () => (refuse ? err('unreadable') : ok(held)),
    update: async (_file: unknown, fn: (current: unknown) => unknown) => {
      if (refuse) return err('refused');
      held = fn(held);
      return ok(held);
    },
    held: () => held,
  };
}

describe('the logins nobody has tried, held in state', () => {
  it('should keep ids only, in the one declared document', async () => {
    const state = memoryState();
    const store = untriedStore(state as never);
    should(await store.read()).eql([]);
    await store.update(logins => [...logins, 'bedrock']);
    should(state.held()).eql({ format: 1, logins: ['bedrock'] });
    should(await store.read()).eql(['bedrock']);
  });

  it('should say so when the document cannot be read or written', async () => {
    const store = untriedStore(memoryState(true) as never);
    await store.read().should.be.rejectedWith(/could not be read/u);
    await store.update(logins => logins).should.be.rejectedWith(/could not be written/u);
  });
});

describe('whether a model answered on a login', () => {
  const entry = (role: string, data?: unknown) => ({ id: 'e', at: '2026-12-30T00:00:00Z', role, text: 'words', data });
  const over = (entries: readonly unknown[], login = 'bedrock') =>
    answersOf(
      () =>
        ({
          list: async () => [{ id: 'f', login }],
          reading: async () => ({ transcript: { read: async () => entries } }),
        }) as never,
    ).answeredOn('bedrock');

  it('should count a reply a model wrote, on this login only', async () => {
    should(await over([entry('user'), entry('assistant')])).be.true();
    should(await over([entry('assistant')], 'another')).be.false();
  });

  it('should not count a line the tool wrote itself, nor a message nobody answered', async () => {
    should(await over([entry('user'), entry('assistant', { synthetic: true })])).be.false();
    should(await over([entry('user')])).be.false();
    should(await over([])).be.false();
  });

  it('should know of no answer while Ferrets is off, cannot read, or has no such conversation', async () => {
    should(await answersOf(() => undefined).answeredOn('bedrock')).be.false();
    should(await answersOf(() => ({ list: async () => [] }) as never).answeredOn('bedrock')).be.false();
    const gone = { list: async () => [{ id: 'f', login: 'bedrock' }], reading: async () => undefined };
    should(await answersOf(() => gone as never).answeredOn('bedrock')).be.false();
  });
});
