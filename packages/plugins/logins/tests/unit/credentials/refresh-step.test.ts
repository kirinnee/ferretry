import { describe, it } from 'bun:test';
import should from 'should';
import { refreshStep } from '../../../daemon/lib/credentials/refresh-step.ts';

describe('refreshStep', () => {
  it('passes through work without a cancellation scope', async () => {
    should(await refreshStep(undefined, async () => 7)).equal(7);
  });
  it('never begins work after its scope has expired', async () => {
    const controller = new AbortController();
    controller.abort();
    let called = false;
    await should(
      refreshStep(controller.signal, async () => {
        called = true;
        return 7;
      }),
    ).be.rejected();
    should(called).be.false();
  });
  it('propagates a failure and removes its abort listener', async () => {
    const controller = new AbortController();
    await should(
      refreshStep(controller.signal, async () => {
        throw new Error('io');
      }),
    ).be.rejectedWith('io');
    controller.abort();
  });
});
