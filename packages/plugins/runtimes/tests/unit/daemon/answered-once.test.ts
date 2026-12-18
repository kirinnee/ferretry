/**
 * `answeredOnce`: a pure judgment asked again for the same text (and the same word before it) is answered from memory,
 * and a different text, or the same text after a different word, is judged afresh. Fake values only.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { answeredOnce } from '../../../daemon/lib/service/answered-once.ts';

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
});
