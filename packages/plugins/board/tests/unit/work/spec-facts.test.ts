import { describe, it } from 'bun:test';
import should from 'should';
import type { TaskId } from '../../../contract/index.ts';
import { hasProvenCheck, provenCheckNames } from '../../../daemon/lib/work/spec-facts.ts';

const F2 = 'F2' as TaskId;
const spec = (proven: string | undefined): string =>
  [
    '## Goal',
    'ship it',
    '',
    ...(proven === undefined ? [] : ['## Proven check', proven]),
    '## Rollback',
    'revert',
  ].join('\n');

describe('hasProvenCheck', () => {
  it('should be false for no spec, no section, an empty section and every way of saying none', () => {
    // Arrange
    const texts = [
      undefined,
      spec(undefined),
      spec(''),
      spec('none'),
      spec('None.'),
      spec('- none'),
      spec('n/a'),
      spec('no'),
    ];

    // Act
    const answers = texts.map(text => hasProvenCheck(text));

    // Assert
    should(answers).deepEqual(texts.map(() => false));
  });

  it('should be true for a check in words, in a list or after a comment, and false for a comment alone', () => {
    // Arrange
    const checks = ['a quiet watch window on &F2', '- the owner tries it', '<!-- hint -->\nwatch &F2'];

    // Act
    const answers = checks.map(check => hasProvenCheck(spec(check)));
    const hidden = hasProvenCheck(spec('<!-- say none if none -->'));

    // Assert
    should(answers).deepEqual([true, true, true]);
    should(hidden).equal(false);
  });
});

describe('provenCheckNames', () => {
  it('should name a watch in a sentence, a list item or a detail of an item', () => {
    // Arrange
    const texts = ['a quiet window of &F2 proves it', '- watch &F2', '- watch\n    - &F2.', '&F2'];

    // Act
    const answers = texts.map(text => provenCheckNames(spec(text), F2));

    // Assert
    should(answers).deepEqual([true, true, true, true]);
  });

  it('should not name a longer id, a title, a fenced example, another section or a spec with no check', () => {
    // Arrange
    const texts = [spec('watch &F23'), spec('watch &AF2'), spec('watch F2'), spec('```\n&F2\n```'), spec(undefined)];
    const elsewhere = '## Goal\nwatch &F2\n## Proven check\nnone';

    // Act
    const answers = [...texts, elsewhere, undefined].map(text => provenCheckNames(text, F2));

    // Assert
    should(answers).deepEqual(answers.map(() => false));
  });
});
