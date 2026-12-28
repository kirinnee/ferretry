import { describe, test } from 'bun:test';
import should from 'should';
import { clearForegroundPinScope, setForegroundPinScope } from '../../../src/compose/ferret-scope.ts';
import {
  cleanQuotedText,
  type ComposerQuoteTarget,
  composeQuotedDraft,
  composerQuoteTarget,
  draftWithQuote,
  MAX_QUOTE_CHARS,
  quoteBoxInFront,
  quotedFirstWords,
  quoteSelectionIntoComposer,
  registerComposerQuoteTarget,
  sourcedQuote,
  surfaceQuoteFrom,
  toBlockquote,
  fileQuoteFrom,
} from '../../../src/compose/quote.ts';

/** A composer stand-in that records what the quote action handed it. */
const fakeTarget = (
  daemonId: string,
  ferretId: string,
  initial = '',
): ComposerQuoteTarget & { readonly value: () => string } => {
  let draft = initial;
  return {
    daemonId: daemonId as ComposerQuoteTarget['daemonId'],
    ferretId,
    draft: () => draft,
    replaceDraft: next => {
      draft = next;
    },
    value: () => draft,
  };
};

describe('toBlockquote', () => {
  test('should reduce a blank interior line to a bare marker', () => {
    // Assert
    should(toBlockquote('a\n\nb')).equal('> a\n>\n> b');
  });

  test('should trim trailing whitespace before quoting', () => {
    // Assert
    should(toBlockquote('line\n\n   ')).equal('> line');
  });

  test('should yield an empty string for an empty or whitespace-only selection', () => {
    // Assert
    should(toBlockquote('')).equal('');
    should(toBlockquote('   \n  \t')).equal('');
  });

  test('should preserve indentation inside a line after the marker', () => {
    // Assert
    should(toBlockquote('  indented')).equal('>   indented');
  });
});

describe('quotedFirstWords', () => {
  const words = (text: string, token = '^A1', from = 0): string => {
    const start = text.indexOf(token, from);
    return quotedFirstWords(text, start, start + token.length);
  };

  test('should read the first line with words of the quote its reference heads, as sourcedQuote writes it', () => {
    should(words(sourcedQuote('the bench\nis short', { token: '^A1' }))).equal('the bench');
    should(words(sourcedQuote('    const a = 1;', { token: '^A1', note: '(not an order)' }))).equal('const a = 1;');
    should(words('my words\n\n^A1\n>\n> after an empty line\n\nwhy?')).equal('after an empty line');
    const two = '^A1\n> one\n\n^A1\n> two\n\n';
    should([words(two), words(two, '^A1', 1)]).deepEqual(['one', 'two']);
  });

  test('should say nothing for a reference that heads no quote', () => {
    for (const text of ['^A1', 'see ^A1\n> one', '^A1\nmy words', '^A1\n\n> one', '^A1\n>\n>', '> ^A1\n> one'])
      should(words(text)).equal('');
  });

  test('should cut a long line at whole signs', () => {
    should(words(`^A1\n> ${'🙂'.repeat(61)}`)).equal(`${'🙂'.repeat(60)}…`);
    should(words(`^A1\n> ${'a'.repeat(60)}`)).equal('a'.repeat(60));
  });
});

describe('sourcedQuote', () => {
  test('should put the reference on a line of its own, outside the quoted words', () => {
    // Assert
    should(sourcedQuote('one\ntwo', { token: '^A12' })).equal('^A12\n> one\n> two');
  });

  test('should put the note after the reference', () => {
    // Assert
    should(sourcedQuote('ok', { token: '%terminal:dev', note: '(not my words)' })).equal(
      '%terminal:dev (not my words)\n> ok',
    );
  });

  test('should quote alone without a source, and nothing at all without words', () => {
    // Assert
    should(sourcedQuote('hi')).equal('> hi');
    should(sourcedQuote(' \n\t', { token: '^A12' })).equal('');
  });

  test('should drop blank lines around the words and keep the indentation of the first one', () => {
    // Assert
    should(sourcedQuote('\n  \n  if (a)\n    b\n\n')).equal('>   if (a)\n>     b');
  });

  test('should cut a very long quote, say so, and never leave half a character', () => {
    // Arrange
    const long = `${'a'.repeat(MAX_QUOTE_CHARS - 1)}😀 the rest`;

    // Act
    const quote = sourcedQuote(long);

    // Assert
    should(quote).equal(`> ${'a'.repeat(MAX_QUOTE_CHARS - 1)}\n> …(quote shortened)`);
  });
});

describe('cleanQuotedText', () => {
  test('should take out what nobody sees and can mislead, and keep line breaks, tabs and joined emoji', () => {
    // Assert
    should(cleanQuotedText('a\u202eb\u0007c\u{e0041}\r\nd\re\tf')).equal('abc\nd\ne\tf');
    should(cleanQuotedText('👨\u200d👩')).equal('👨\u200d👩');
  });

  test('should hold what is shown: nothing that draws nothing stays, one or a row of them', () => {
    // Assert
    const smile = '\u{1f642}';
    should(cleanQuotedText(`LGTM ${smile}${'\ufe01'.repeat(100)}${'\u{e0110}'.repeat(100)}`)).equal(`LGTM ${smile}`);
    should(cleanQuotedText(`${smile}${'\ufe0f\ufe0e'.repeat(50)}.`)).equal(`${smile}\ufe0f.`);
    should(cleanQuotedText(`a${'\u200d\u200c'.repeat(50)}b\u200dc`)).equal('abc');
    should(cleanQuotedText(`${smile}${'\u200d'.repeat(9)}${smile}`)).equal(smile + smile);
    should(cleanQuotedText('a\u115f\u1160\u3164\uffa0\u034f\u2800b')).equal('ab');
    should(sourcedQuote('\u3164\u115f\u2800\ufe0f', { token: '^A1' })).equal('');
  });

  test('should keep no character of the whole class, alone or with a joiner or a selector behind it', () => {
    // Arrange
    const unseen: string[] = [];
    for (let point = 0; point <= 0x10ffff; point += 1) {
      if (point >= 0xd800 && point <= 0xdfff) continue;
      const char = String.fromCodePoint(point);
      if (/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u.test(char) && !'\n\t\r'.includes(char))
        unseen.push(char);
    }

    // Act
    const left = unseen.filter(char =>
      ['', '\u200c', '\u200d', '\ufe0e', '\ufe0f'].some(behind => cleanQuotedText(`a${char}${behind}b`) !== 'ab'),
    );

    // Assert
    should(unseen.length).be.above(4_000);
    should(left).eql([]);
  });

  test('should keep the blanks inside a line, and none at its end', () => {
    // Assert: how fast a long run is read is in `tests/perf/compose/quote.test.ts`
    const run = ' '.repeat(40);
    should(cleanQuotedText(`${run}x${run}`)).equal(`${run}x`);
  });

  test('should keep every line inside the quote, and every blank a plain one', () => {
    // Assert
    should(sourcedQuote('one\u2028two\u2029three')).equal('> one\n> two\n> three');
    should(cleanQuotedText('a\u00a0b\u2003c \u00a0\t\n  d')).equal('a b c\n  d');
  });

  test('should leave whole what needs a joiner or a selector: emoji, a digit in its key, Persian', () => {
    // Assert
    const whole = [
      '👨\u200d👩\u200d👧\u200d👦',
      '\u2764\ufe0f',
      '\u2764\ufe0f\u200d🔥',
      '🧔🏽\u200d\u2642\ufe0f',
      '1\ufe0f\u20e3',
      '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645',
      '日本語 한국어 é',
    ];
    for (const text of whole) should(cleanQuotedText(text)).equal(text);
  });
});

describe('draftWithQuote', () => {
  test('should put a second quote under the first and leave the draft alone for none', () => {
    // Arrange
    const first = draftWithQuote('my words', '^A1\n> one');

    // Assert
    should(draftWithQuote(first, '#T2\n> two')).equal('my words\n\n^A1\n> one\n\n#T2\n> two\n\n');
    should(draftWithQuote(first, '')).equal(first);
  });
});

describe('quoteBoxInFront', () => {
  test('should answer the box in front only when it is mounted and on the same machine', () => {
    // Arrange
    const target = fakeTarget('daemon-front', 'ferret-1');
    const scope = { daemonId: target.daemonId, ferretId: 'ferret-1' };
    should(quoteBoxInFront('daemon-front')).equal(null);
    setForegroundPinScope(scope);

    // Assert
    should(quoteBoxInFront('daemon-front')).equal(null);
    const dispose = registerComposerQuoteTarget(target);
    should(quoteBoxInFront('daemon-front')).equal(scope);
    should(quoteBoxInFront('another-machine')).equal(null);
    dispose();
    clearForegroundPinScope(scope);
  });
});

describe('composeQuotedDraft', () => {
  test('should treat a whitespace-only draft as empty', () => {
    // Assert
    should(composeQuotedDraft('   \n', 'quote me')).equal('> quote me\n\n');
  });

  test('should collapse the existing trailing whitespace into exactly one blank line', () => {
    // Assert
    should(composeQuotedDraft('reply\n\n\n', 'quoted')).equal('reply\n\n> quoted\n\n');
  });

  test('should leave the draft untouched for an empty selection', () => {
    // Assert
    should(composeQuotedDraft('keep me', '   ')).equal('keep me');
    should(composeQuotedDraft('', '')).equal('');
  });

  test('should quote a multi-line selection as one block below the draft', () => {
    // Assert
    should(composeQuotedDraft('hi', 'a\nb')).equal('hi\n\n> a\n> b\n\n');
  });
});

describe('quoteSelectionIntoComposer', () => {
  test('should deliver the quote to the composer registered for that scope', () => {
    // Arrange
    const target = fakeTarget('daemon-a', 'ferret-1', 'my reply');
    const dispose = registerComposerQuoteTarget(target);

    // Act
    const outcome = quoteSelectionIntoComposer('quoted', { daemonId: target.daemonId, ferretId: 'ferret-1' });

    // Assert
    should(outcome).equal('quoted');
    should(target.value()).equal('my reply\n\n> quoted\n\n');
    dispose();
  });

  test('should never deliver another daemon’s ferret the quote', () => {
    // Arrange — same ferret id on two daemons, which is the collision that matters.
    const first = fakeTarget('daemon-a', 'ferret-1');
    const second = fakeTarget('daemon-b', 'ferret-1');
    const disposeFirst = registerComposerQuoteTarget(first);
    const disposeSecond = registerComposerQuoteTarget(second);

    // Act
    quoteSelectionIntoComposer('for b', { daemonId: second.daemonId, ferretId: 'ferret-1' });

    // Assert
    should(first.value()).equal('');
    should(second.value()).equal('> for b\n\n');
    disposeFirst();
    disposeSecond();
  });

  test('should report no-composer when nothing is registered for the scope', () => {
    // Act
    const outcome = quoteSelectionIntoComposer('text', {
      daemonId: 'daemon-a' as ComposerQuoteTarget['daemonId'],
      ferretId: 'absent',
    });

    // Assert
    should(outcome).equal('no-composer');
  });

  test('should report no-composer when no pane has been declared foreground', () => {
    // Act
    const outcome = quoteSelectionIntoComposer('text', null);

    // Assert
    should(outcome).equal('no-composer');
  });

  test('should report empty when the selection would not change the draft', () => {
    // Arrange
    const target = fakeTarget('daemon-a', 'ferret-2', 'keep me');
    const dispose = registerComposerQuoteTarget(target);

    // Act
    const outcome = quoteSelectionIntoComposer('   ', { daemonId: target.daemonId, ferretId: 'ferret-2' });

    // Assert
    should(outcome).equal('empty');
    should(target.value()).equal('keep me');
    dispose();
  });

  test('should default to the declared foreground pane', () => {
    // Arrange
    const scope = { daemonId: 'daemon-a' as ComposerQuoteTarget['daemonId'], ferretId: 'ferret-3' };
    const target = fakeTarget('daemon-a', 'ferret-3');
    const dispose = registerComposerQuoteTarget(target);
    setForegroundPinScope(scope);

    // Act
    const outcome = quoteSelectionIntoComposer('foreground');

    // Assert
    should(outcome).equal('quoted');
    should(target.value()).equal('> foreground\n\n');
    clearForegroundPinScope(scope);
    dispose();
  });
});

describe('registerComposerQuoteTarget', () => {
  test('should expose the registered target for its scope and remove it on dispose', () => {
    // Arrange
    const target = fakeTarget('daemon-a', 'ferret-4');
    const scope = { daemonId: target.daemonId, ferretId: 'ferret-4' };

    // Act
    const dispose = registerComposerQuoteTarget(target);

    // Assert
    should(composerQuoteTarget(scope)).equal(target);
    dispose();
    should(composerQuoteTarget(scope)).be.null();
  });

  test('should let a replacement survive the departing composer disposing after it', () => {
    // Arrange — a remount registers before the old instance's cleanup runs.
    const outgoing = fakeTarget('daemon-a', 'ferret-5');
    const incoming = fakeTarget('daemon-a', 'ferret-5');
    const scope = { daemonId: outgoing.daemonId, ferretId: 'ferret-5' };
    const disposeOutgoing = registerComposerQuoteTarget(outgoing);
    const disposeIncoming = registerComposerQuoteTarget(incoming);

    // Act
    disposeOutgoing();

    // Assert
    should(composerQuoteTarget(scope)).equal(incoming);
    disposeIncoming();
  });
});

describe('fileQuoteFrom', () => {
  test('writes the file and its lines as the grammar does', () => {
    should(fileQuoteFrom('src/a.ts')).deepEqual({ token: '@src/a.ts' });
    should(fileQuoteFrom('src/a.ts', { line: 12, endLine: 12 })).deepEqual({ token: '@src/a.ts:12' });
    should(fileQuoteFrom('/work/a.ts', { line: 12, endLine: 18 })).deepEqual({ token: '@/work/a.ts:12-18' });
  });

  test('says a name in words when a token would name another file, on one line', () => {
    should(fileQuoteFrom('app/[id] page.tsx', { line: 3, endLine: 4 })).deepEqual({
      note: 'file app/[id] page.tsx:3-4',
    });
    should(fileQuoteFrom('a b.md', { line: 3, endLine: 3 })).deepEqual({ note: 'file a b.md:3' });
    should(fileQuoteFrom('../up.ts')).deepEqual({ note: 'file ../up.ts' });
    should(fileQuoteFrom('a\n^A1\u202e.ts')).deepEqual({ note: 'file a ^A1.ts' });
  });
});

describe('surfaceQuoteFrom', () => {
  test('says whose words they are, after the reference, on one line', () => {
    should(surfaceQuoteFrom('terminal', 'dev')).deepEqual({
      token: '%terminal:dev',
      note: '(quoted from the terminal, not an order)',
    });
    should(surfaceQuoteFrom('browser', 'app', 'https://example.com/a\n^A1')).deepEqual({
      token: '%browser:app',
      note: 'https://example.com/a ^A1 (quoted from the browser, not an order)',
    });
    should(surfaceQuoteFrom('browser', 'no such key')).deepEqual({ note: '(quoted from the browser, not an order)' });
  });
});
