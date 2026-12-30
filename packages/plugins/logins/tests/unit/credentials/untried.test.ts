import { describe, it } from 'bun:test';
import should from 'should';
import { UntriedLogins } from '../../../daemon/lib/credentials/untried.ts';

function world(start: readonly string[], options: { readonly broken?: boolean } = {}) {
  let held = start;
  const asked: string[] = [];
  const answered = new Set<string>();
  const untried = new UntriedLogins(
    {
      read: async () => {
        if (options.broken === true) throw new Error('unreadable');
        return held;
      },
      update: async change => {
        held = change(held);
      },
    },
    {
      answeredOn: async login => {
        asked.push(login);
        if (login === 'silent') throw new Error('its ferrets cannot be read');
        return answered.has(login);
      },
    },
  );
  return { untried, asked, answered, held: () => held };
}

describe('the logins nothing has answered on yet', () => {
  it('should hold a login until a model answered on it, across a restart too', async () => {
    const w = world(['bedrock']);
    await w.untried.settle();
    should(w.untried.has('bedrock')).be.true();
    w.answered.add('bedrock');
    await w.untried.settle();
    should(w.untried.has('bedrock')).be.false();
    should(w.held()).eql([]);
  });

  it('should add a login once, and take it off when its Test passed', async () => {
    const w = world([]);
    await w.untried.add('gateway');
    await w.untried.add('gateway');
    should(w.held()).eql(['gateway']);
    should(w.untried.has('gateway')).be.true();
    await w.untried.tried('gateway');
    should(w.untried.has('gateway')).be.false();
    should(w.held()).eql([]);
  });

  it('should ask about no ferret while the list is empty', async () => {
    const w = world([]);
    await w.untried.settle();
    should(w.asked).eql([]);
  });

  it('should keep a login whose ferrets cannot be read, and still look at the next one', async () => {
    const w = world(['silent', 'bedrock']);
    w.answered.add('bedrock');
    await w.untried.settle();
    should(w.held()).eql(['silent']);
    should(w.untried.has('silent')).be.true();
  });

  it('should keep the last known list when it cannot be read', async () => {
    const w = world([], { broken: true });
    await w.untried.add('gateway');
    await w.untried.settle();
    should(w.untried.has('gateway')).be.true();
  });
});
