import { describe, it } from 'bun:test';
import should from 'should';
import {
  FerretSignalRequestSchema,
  OVER_LAST_WORDS_MAX,
  overQuestionKey,
  overQuestionText,
  WaitedAnswerSchema,
  WaitedRequestSchema,
} from '../../../contract/index.ts';

/** The shapes of "a helper's turn is over and it never said done": what a wait sends, what it is told, what a hook reports. */

describe('what a wait sends', () => {
  it('should take whole seconds from 5 to 120 and nothing else', () => {
    for (const forSeconds of [5, 20, 120]) should(WaitedRequestSchema.safeParse({ forSeconds }).success).equal(true);
    for (const body of [
      {},
      { forSeconds: 4 },
      { forSeconds: 121 },
      { forSeconds: 20.5 },
      { forSeconds: '20' },
      { forSeconds: 20, extra: 1 },
    ])
      should(WaitedRequestSchema.safeParse(body).success).equal(false);
  });
});

describe('what a wait is told', () => {
  it('should be asked or not, and over or null', () => {
    should(WaitedAnswerSchema.safeParse({ asked: false, over: null }).success).equal(true);
    should(WaitedAnswerSchema.safeParse({ asked: true, over: { since: '2026-12-24T23:00:00.000Z' } }).success).equal(
      true,
    );
    should(WaitedAnswerSchema.safeParse({ asked: true }).success).equal(false);
    should(WaitedAnswerSchema.safeParse({ asked: true, over: null, more: 1 }).success).equal(false);
  });

  it('should carry last words of at most 2,000 characters, and none empty', () => {
    const over = (lastWords: string) => ({ asked: true, over: { since: '2026-12-24T23:00:00.000Z', lastWords } });
    should(WaitedAnswerSchema.safeParse(over('a'.repeat(OVER_LAST_WORDS_MAX))).success).equal(true);
    should(WaitedAnswerSchema.safeParse(over('a'.repeat(OVER_LAST_WORDS_MAX + 1))).success).equal(false);
    should(WaitedAnswerSchema.safeParse(over('')).success).equal(false);
  });
});

describe('the question and its key', () => {
  it('should say finished, waiting and otherwise-go-on, naming the binary it is given', () => {
    const text = overQuestionText('fy');
    should(text).startWith('Your turn is over and nothing of yours is running.');
    should(text).containEql('`fy signal done "<result>"`');
    should(text).containEql('`fy signal waiting --on "<what>" --until <how long, like 45m>`');
    should(text).endWith('Otherwise go on.');
  });

  it('should send a helper that needs its lead to its last words, never to a wait or to help, which stops it', () => {
    const text = overQuestionText('fy');
    should(text).containEql(
      'Need an answer or a decision from your lead: write it here as your last words and end your turn without a signal, your lead gets them.',
    );
    should(text).endWith(
      'Waiting for something that comes by itself: `fy signal waiting --on "<what>" --until <how long, like 45m>`. Otherwise go on.',
    );
    should(text).not.containEql('signal help');
  });

  it('should name one question by ferret, launch and the claim’s own time', () => {
    should(overQuestionKey('f1', 2, '2026-12-24T23:00:00.000Z')).equal('over:f1:2:2026-12-24T23:00:00.000Z');
  });
});

describe('the background word of a turn-done report', () => {
  it('should be none or some, and only on a turn-done', () => {
    should(FerretSignalRequestSchema.safeParse({ kind: 'turn-done', background: 'none' }).success).equal(true);
    should(FerretSignalRequestSchema.safeParse({ kind: 'turn-done', background: 'some' }).success).equal(true);
    should(FerretSignalRequestSchema.safeParse({ kind: 'turn-done' }).success).equal(true);
    should(FerretSignalRequestSchema.safeParse({ kind: 'turn-done', background: 'unknown' }).success).equal(false);
    should(FerretSignalRequestSchema.safeParse({ kind: 'waiting-idle', background: 'none' }).success).equal(false);
  });
});
