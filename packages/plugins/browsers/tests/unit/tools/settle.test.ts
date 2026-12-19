import { describe, it } from 'bun:test';
import should from 'should';
import { settledWhen } from '../../../daemon/tools/settle.ts';

describe('waiting for the owner’s part of a sign-in to be over', () => {
  const world = (answers: readonly (boolean | 'throws')[]) => {
    const slept: number[] = [];
    let asked = 0;
    return {
      slept,
      asked: () => asked,
      ports: {
        open: async () => {
          const answer = answers[Math.min(asked++, answers.length - 1)];
          if (answer === 'throws') throw new Error('gone');
          return answer === true;
        },
        sleep: async (ms: number) => void slept.push(ms),
        pollMs: 2,
        capMs: 10,
      },
    };
  };

  it('should settle as soon as the request is no longer open (answered, refused, expired, cancelled)', async () => {
    const { ports, slept } = world([true, true, false]);
    should(await settledWhen(ports)).equal('over');
    should(slept).eql([2, 2]);
  });

  it('should settle at once for a request that was never open', async () => {
    const { ports, slept } = world([false]);
    await settledWhen(ports);
    should(slept).eql([]);
  });

  it('should give up at the cap for a request that never settles', async () => {
    const { ports, asked } = world([true]);
    should(await settledWhen(ports)).equal('timeout');
    should(asked()).equal(5);
  });

  it('should treat a question that throws as over, so a failure never holds the turn', async () => {
    const { ports } = world([true, 'throws']);
    should(await settledWhen(ports)).equal('over');
  });
});
