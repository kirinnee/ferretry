import { describe, it } from 'bun:test';
import should from 'should';
import { FencedError, SweepFence } from '../../daemon/lib/sweep-fence.ts';

function world() {
  let now = 0;
  const fence = new SweepFence(() => now);
  return {
    fence,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const never = new Promise<never>(() => undefined);

describe('the sweep fence', () => {
  it('should refuse nothing outside a run, and nothing inside a live one', async () => {
    const { fence } = world();
    should(fence.refusal()).be.undefined();
    await fence.wrap('sweep', async () => {
      should(fence.refusal()).be.undefined();
    })();
  });

  it('should carry the token through awaits, so a revoked run refuses every port after the fence', async () => {
    const { fence } = world();
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const seen: string[] = [];
    const ports = fence.guarded({
      write: async (what: string) => {
        seen.push(what);
      },
      nested: {
        send: async (what: string) => {
          seen.push(`nested:${what}`);
        },
      },
    });
    const old = fence.wrap('sweep', async () => {
      await ports.write('before');
      await gate;
      for (const call of [async () => await ports.write('after'), async () => await ports.nested.send('after')]) {
        try {
          await call();
        } catch (error) {
          seen.push(`refused:${(error as Error).name}`);
        }
      }
    })();
    await Promise.resolve();
    await Promise.resolve();
    should(fence.revoke(fence.stuck(0))).be.true();
    release();
    await old;
    should(seen).eql(['before', 'refused:FencedError', 'refused:FencedError']);
    should(fence.finished()).equal(0);
  });

  it('should count a sweep that ends unrevoked as finished, and a task as no sweep', async () => {
    const { fence } = world();
    await fence.wrap('sweep', async () => undefined)();
    await fence.wrap('task', async () => undefined)();
    should(fence.finished()).equal(1);
  });

  it('should find a sweep with no progress for the quiet time, and not one that is making calls', async () => {
    const { fence, advance } = world();
    const ports = fence.guarded({ step: async () => undefined });
    void fence.wrap('sweep', async () => {
      await never;
    })();
    void fence.wrap('sweep', async () => {
      advance(100_000);
      await ports.step();
      await never;
    })();
    await Promise.resolve();
    await Promise.resolve();
    advance(60_000);
    should(fence.stuck(120_000).length).equal(1);
    advance(60_000);
    should(fence.stuck(120_000).length).equal(2);
    should(fence.stuck(0).every(run => run.kind === 'sweep')).be.true();
  });

  it('should never call a task stuck, only a sweep', async () => {
    const { fence, advance } = world();
    void fence.wrap('task', async () => await never)();
    await Promise.resolve();
    advance(1_000_000);
    should(fence.stuck(1)).eql([]);
  });

  it('should answer false for a run that was already revoked or already over, and count the old runs still in the air', async () => {
    const { fence } = world();
    void fence.wrap('sweep', async () => await never)();
    await Promise.resolve();
    const [run] = fence.stuck(0);
    should(fence.revoke([run as never])).be.true();
    should(fence.waiting()).equal(1);
    should(fence.revoke([run as never])).be.false();
    should(fence.stuck(0)).eql([]);
  });

  it('should keep a guarded method on its own object and its own results', async () => {
    const { fence } = world();
    class Counter {
      #n = 0;
      bump(): number {
        return ++this.#n;
      }
      readonly items = [1, 2];
      readonly plain = 'text';
    }
    const counter = fence.guarded(new Counter());
    should(counter.bump()).equal(1);
    should(counter.bump()).equal(2);
    should(counter.items).eql([1, 2]);
    should(counter.plain).equal('text');
    should(fence.guarded(counter)).not.equal(undefined);
    const again = fence.guarded({ a: 1 });
    should(fence.guarded(again)).equal(again);
  });

  it('should throw a FencedError that names what happened', () => {
    should(new FencedError().message).match(/replaced/u);
  });
});
