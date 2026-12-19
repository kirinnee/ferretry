/**
 * `answeredOnce`: a pure judgment asked again for the same text (and the same word before it) is answered from memory,
 * and a different text, or the same text after a different word, is judged afresh; a text that rarely repeats is not remembered. Fake values only.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { answeredOnce, PROBE_QUESTIONS } from '../../../daemon/lib/service/answered-once.ts';

describe('answeredOnce', () => {
  it('should judge a text once however often it is asked', () => {
    // Arrange
    const asked: string[] = [];
    const judge = answeredOnce((text: string) => {
      asked.push(text);
      return text.length > 2;
    });

    // Act
    const answers = [judge('ab'), judge('ab'), judge('abc'), judge('abc'), judge('ab')];

    // Assert
    should(answers).eql([false, false, true, true, false]);
    should(asked).eql(['ab', 'abc']);
  });

  it('should judge the same text again after a different word before it, and keep a false answer', () => {
    // Arrange
    const asked: (string | undefined)[] = [];
    const judge = answeredOnce((text: string, before?: string) => {
      asked.push(before);
      return before === '--flag' && text === 'x';
    });

    // Act
    const answers = [judge('x'), judge('x', '--flag'), judge('x', '--other'), judge('x', '--flag'), judge('x')];

    // Assert
    should(answers).eql([false, true, false, true, false]);
    should(asked).eql([undefined, '--flag', '--other']);
  });

  it('should go on remembering when half of the first questions are repeats', () => {
    // Arrange
    let asked = 0;
    const judge = answeredOnce((text: string) => {
      asked += 1;
      return text.length;
    });
    const texts = Array.from({ length: PROBE_QUESTIONS }, (_, at) => `t${String(at % (PROBE_QUESTIONS / 2))}`);

    // Act
    for (const text of texts) judge(text);
    const before = asked;
    judge('t0');
    judge('t1');

    // Assert
    should(before).equal(PROBE_QUESTIONS / 2);
    should(asked).equal(before);
    should(judge.remembering).be.true();
  });

  it('should stop remembering when fewer than half of the first questions are repeats, and judge as asked', () => {
    // Arrange
    let asked = 0;
    const judge = answeredOnce((text: string) => {
      asked += 1;
      return text.length;
    });
    const texts = Array.from({ length: PROBE_QUESTIONS }, (_, at) => `t${String(at)}`);

    // Act
    const answers = texts.map(text => judge(text));
    const before = asked;
    const again = [judge('t0'), judge('t0')];

    // Assert
    should(before).equal(PROBE_QUESTIONS);
    should(answers).eql(texts.map(text => text.length));
    should(again).eql([2, 2]);
    should(asked).equal(before + 2);
    should(judge.remembering).be.false();
  });

  it('should decide on the last question of the probe and not before it', () => {
    // Arrange
    let asked = 0;
    const judge = answeredOnce((text: string) => {
      asked += 1;
      return text;
    });

    // Act: PROBE_QUESTIONS - 1 distinct questions, then one repeat of the first: half is not reached.
    for (let at = 0; at < PROBE_QUESTIONS - 1; at += 1) judge(`t${String(at)}`);
    judge('t0');
    const afterProbe = asked;
    judge('t1');
    judge('t1');

    // Assert
    should(afterProbe).equal(PROBE_QUESTIONS - 1);
    should(asked).equal(afterProbe + 2);
    should(judge.remembering).be.false();
  });
});
