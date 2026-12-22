import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import {
  CONFIG_FILE_MAX_BYTES,
  CONFIG_TOO_LARGE,
  configTextTooLarge,
  clearYamlLogSwitches,
  documentYaml,
  editConfigText,
  readConfigText,
  readConfigTextToEdit,
  sameConfigValue,
  setConfigKey,
} from '../../src/yaml-text.ts';
import { hostileReads, refusalOf } from './yaml-text-hostile.ts';

const MODELINE = '# yaml-language-server: $schema=../.schema/machine.json';

/** The value a text means, failing the test when the text does not parse. */
const meaningOf = (text: string): unknown => {
  const read = readConfigText(text);
  if (!read.ok) throw new Error(`expected the text to parse: ${JSON.stringify(read.errors)}`);
  return read.read.value;
};

const occurrences = (text: string, part: string): number => text.split(part).length - 1;

describe('readConfigText', () => {
  it('should read a document into its plain value', () => {
    // Arrange
    const input = 'a: 1\nb:\n  - x\n  - y\nc:\n  d: true\n';

    // Act
    const actual = meaningOf(input);

    // Assert
    should(actual).deepEqual({ a: 1, b: ['x', 'y'], c: { d: true } });
  });

  it('should read an empty file as an empty mapping', () => {
    // Act
    const actual = meaningOf('');

    // Assert
    should(actual).deepEqual({});
  });

  it('should read a file that is only comments as an empty mapping', () => {
    // Act
    const actual = meaningOf('# nothing here yet\n');

    // Assert
    should(actual).deepEqual({});
  });

  it('should read with YAML 1.2, so off and no stay strings', () => {
    // Act
    const actual = meaningOf('a: off\nb: no\nc: yes\nd: false\n');

    // Assert
    should(actual).deepEqual({ a: 'off', b: 'no', c: 'yes', d: false });
  });

  it('should answer a syntax error with its line and column and the first line of the message only', () => {
    // Arrange
    const input = 'a: 1\nb: [\n';

    // Act
    const actual = readConfigText(input);

    // Assert
    should(actual.ok).be.false();
    if (actual.ok) return;
    should(actual.errors.length).be.above(0);
    should(actual.errors[0]?.position).deepEqual({ line: 3, column: 1 });
    should(actual.errors[0]?.message).not.containEql('\n');
  });

  it('should refuse a duplicate key, pointing at the second one', () => {
    // Arrange
    const input = 'a: 1\na: 2\n';

    // Act
    const actual = readConfigText(input);

    // Assert
    should(actual).deepEqual({
      ok: false,
      errors: [{ message: 'a key is written twice in the same mapping', position: { line: 2, column: 1 } }],
    });
  });

  it('should refuse every duplicate key, nested or in braces, in the order they are written', () => {
    // Arrange: 0x1 is the integer 1, so it is the same key as 1 — the parser's own rule.
    const input = 'a:\n  b: 1\n  b: 2\nc: {d: 1, d: 2}\n1: x\n0x1: y\n';

    // Act
    const actual = readConfigText(input);

    // Assert
    should(actual.ok).be.false();
    if (actual.ok) return;
    should(actual.errors.map(error => error.position?.line)).deepEqual([3, 4, 6]);
  });

  it('should not call the same key in two mappings, or two .nan keys, a duplicate', () => {
    // Act
    const actual = meaningOf('a: {x: 1}\nb: {x: 1}\n.nan: 1\n.NaN: 2\n');

    // Assert
    should(Object.keys(actual as object)).deepEqual(['a', 'b', 'NaN']);
  });
});

describe('readConfigText — no message quotes the file', () => {
  /** A word only the file holds: a message that repeated any part of the file would carry it. */
  const WORD = 'zebraquartz';
  const BROKEN = [
    `a: !${WORD}!x 1\n`,
    `? !${WORD}!y a\n: 1\n`,
    `a: "\\q${WORD}"\n`,
    `a: &${WORD} &b 1\n`,
    `a: !x !${WORD} 1\n`,
    `${WORD}: [\n`,
    `a: b: ${WORD}\n`,
    `a:\n\t${WORD}: 1\n`,
    `a: 1\n---\n${WORD}: 2\n`,
    `a: *${WORD} &x\n`,
    `- ${WORD}\na: 1\n`,
    `"${WORD}\n`,
    `a: @${WORD}\n`,
    `${WORD}: 1\n${WORD}: 2\n`,
    `a: *${WORD}\n`,
    `a: &${WORD} [*${WORD}]\n`,
  ];

  for (const text of BROKEN) {
    it(`should refuse ${JSON.stringify(text)} in a fixed sentence and a line, never a word of the text`, () => {
      // Act
      const actual = readConfigText(text);

      // Assert
      should(actual.ok).be.false();
      if (actual.ok) return;
      should(actual.errors.length).be.above(0);
      should(JSON.stringify(actual.errors)).not.containEql(WORD);
      for (const error of actual.errors) should(error.position?.line).be.a.Number();
    });
  }

  it('should refuse to set a key in a text that does not parse without quoting it', () => {
    // Act
    const act = (text: string) => () => setConfigKey(text, 'a', 1);

    // Assert
    should(act(`a: !${WORD}!x 1\n`)).throw(/^the file does not parse: a tag/u);
    should(act(`${WORD}: 1\n${WORD}: 2\n`)).throw(
      'the file does not parse: a key is written twice in the same mapping',
    );
  });

  describe('the library never writes a key out as a warning', () => {
    const emit = process.emitWarning;
    const warn = console.warn;
    afterEach(() => {
      process.emitWarning = emit;
      console.warn = warn;
    });

    it('should refuse a mapping whose key is a collection, in a fixed sentence, without printing that key', () => {
      // Arrange
      const printed: unknown[] = [];
      process.emitWarning = ((warning: unknown) => printed.push(warning)) as typeof process.emitWarning;
      console.warn = (...parts: unknown[]) => printed.push(parts);

      // Act
      const actual = readConfigText(`[${WORD}]: 1\n`);

      // Assert
      should(actual.ok ? [] : actual.errors).deepEqual([
        { message: 'a key is not a plain string', position: { line: 1, column: 1 } },
      ]);
      should(JSON.stringify(printed.map(String))).not.containEql(WORD);
    });
  });
});

describe('readConfigText — aliases it cannot read are syntax errors, never a throw', () => {
  /** An alias NAME a person could have typed anything into; no message may repeat it. */
  const NAME = 'private-anchor-name';

  const errorsOf = (text: string) => {
    const read = readConfigText(text);
    if (read.ok) throw new Error('expected the text to be refused');
    return read.errors;
  };

  it('should refuse an alias to an anchor that is not set, at the alias, without naming it', () => {
    // Act
    const errors = errorsOf(`limit: 5\nnote: *${NAME}\n`);

    // Assert
    should(errors).have.length(1);
    should(errors[0]?.message).containEql('not set before it');
    should(errors[0]?.position).deepEqual({ line: 2, column: 7 });
    should(JSON.stringify(errors)).not.containEql(NAME);
  });

  it('should refuse an alias to an anchor set only AFTER it', () => {
    // Act
    const errors = errorsOf(`b: *${NAME}\na: &${NAME} 1\n`);

    // Assert
    should(errors[0]?.position).deepEqual({ line: 1, column: 4 });
    should(JSON.stringify(errors)).not.containEql(NAME);
  });

  it('should refuse an alias loop (an alias inside its own anchor) rather than read a value that never ends', () => {
    // Act
    const inFlow = errorsOf(`a: &${NAME} [*${NAME}]\n`);
    const inBlock = errorsOf(`limit: 5\na: &${NAME}\n  b: *${NAME}\n`);

    // Assert
    should(inFlow[0]?.message).containEql('sits inside the anchor');
    should(inBlock[0]?.message).containEql('sits inside the anchor');
    should(inBlock[0]?.position).deepEqual({ line: 3, column: 6 });
    should(JSON.stringify([inFlow, inBlock])).not.containEql(NAME);
  });

  it('should refuse aliases that expand too far (an alias bomb), at the alias that goes over', () => {
    // Arrange: each anchor holds twelve of the one before, so five steps read out as 12^5 values.
    const many = (alias: string) => Array.from({ length: 12 }, () => `*${alias}`).join(', ');
    const text = `a: &a [1, 2, 3]\nb: &b [${many('a')}]\nc: &c [${many('b')}]\nd: &d [${many('c')}]\ne: [${many('d')}]\n`;

    // Act
    const errors = errorsOf(text);

    // Assert
    should(errors).have.length(1);
    should(errors[0]?.message).containEql('expand too far');
    should(errors[0]?.position?.line).equal(5);
  });

  it('should still read an anchor re-used many times that never multiplies', () => {
    // Arrange: an anchor whose items alias an empty one — the shape the library's own count reads as nothing.
    const text = `e: &e []\na: &a [*e]\nb: [${Array.from({ length: 2000 }, () => '*a').join(', ')}]\n`;

    // Act
    const actual = meaningOf(text) as { readonly b: readonly unknown[] };

    // Assert
    should(actual.b).have.length(2000);
    should(actual.b[0]).deepEqual([[]]);
  });

  it('should resolve an alias to the LAST anchor of its name set before it, as YAML says', () => {
    // Act
    const actual = meaningOf('a: &x 1\nb: *x\nc: &x 2\nd: *x\ne: [&x 3, *x]\n');

    // Assert
    should(actual).deepEqual({ a: 1, b: 1, c: 2, d: 2, e: [3, 3] });
  });

  it('should refuse a loop through a mapping key or a nested sequence', () => {
    // Act
    const throughKey = errorsOf(`a: &${NAME}\n  ? *${NAME}\n  : 1\n`);
    const nested = errorsOf(`a: &${NAME}\n  - - - *${NAME}\n`);

    // Assert
    should(throughKey[0]?.message).containEql('sits inside the anchor');
    should(nested[0]?.message).containEql('sits inside the anchor');
    should(JSON.stringify([throughKey, nested])).not.containEql(NAME);
  });

  it('should still read an alias that resolves', () => {
    // Act
    const actual = meaningOf(`a: &${NAME} { x: 1 }\nb: *${NAME}\n`);

    // Assert
    should(actual).deepEqual({ a: { x: 1 }, b: { x: 1 } });
  });
});

describe('readConfigText — a hostile file is read, or refused, in the right words', () => {
  for (const { label, text, refused } of hostileReads(1 / 32)) {
    it(`should read ${label} to the right answer`, () => {
      // Act
      const actual = readConfigText(text);

      // Assert
      if (refused === undefined) should(actual.ok).be.true();
      else if (refused instanceof RegExp) should(refusalOf(actual)).match(refused);
      else should(refusalOf(actual)).containEql(refused);
    });
  }
});

describe('readConfigText — locate', () => {
  const read = (text: string) => {
    const actual = readConfigText(text);
    if (!actual.ok) throw new Error('expected the text to parse');
    return actual.read;
  };
  const TEXT = 'first: 1\na:\n  b: 1\n  c:\n    - x\n    - y\n';

  it('should place a map path at its KEY, not its value', () => {
    // Arrange
    const subject = read(TEXT);

    // Act
    const actual = subject.locate(['a', 'b']);

    // Assert
    should(actual).deepEqual({ line: 3, column: 3 });
  });

  it('should place a top-level key at its own line', () => {
    // Act
    const actual = read(TEXT).locate(['a']);

    // Assert
    should(actual).deepEqual({ line: 2, column: 1 });
  });

  it('should place a sequence index at the item, which has no key', () => {
    // Act
    const actual = read(TEXT).locate(['a', 'c', 1]);

    // Assert
    should(actual).deepEqual({ line: 6, column: 7 });
  });

  it('should place a path whose key is missing at its parent', () => {
    // Act
    const actual = read(TEXT).locate(['a', 'zz']);

    // Assert
    should(actual).deepEqual({ line: 2, column: 1 });
  });

  it('should place a path whose every part is missing at the start of the document', () => {
    // Act
    const actual = read(TEXT).locate(['q', 'r']);

    // Assert
    should(actual).deepEqual({ line: 1, column: 1 });
  });

  it('should place the empty path at the start of the document', () => {
    // Act
    const actual = read('x: 1\n').locate([]);

    // Assert
    should(actual).deepEqual({ line: 1, column: 1 });
  });

  it('should answer line 1 column 1 for an empty file', () => {
    // Act
    const actual = read('').locate(['anything']);

    // Assert
    should(actual).deepEqual({ line: 1, column: 1 });
  });

  it('should place an index of a document that is itself a sequence at the item', () => {
    // Act
    const actual = read('- a\n- b\n').locate([1]);

    // Assert
    should(actual).deepEqual({ line: 2, column: 3 });
  });

  it('should answer the scalar document for any path when the document is a bare scalar', () => {
    // Act
    const actual = read('hello\n').locate(['x']);

    // Assert
    should(actual).deepEqual({ line: 1, column: 1 });
  });
});

describe('sameConfigValue', () => {
  it.each<[string, unknown, unknown, boolean]>([
    ['equal scalars', 1, 1, true],
    ['different scalars', 1, 2, false],
    ['a number and its string', 1, '1', false],
    ['null and undefined', null, undefined, false],
    ['equal arrays', [1, 'a', [2]], [1, 'a', [2]], true],
    ['arrays of different length', [1, 2], [1], false],
    ['arrays of different items', [1, 2], [1, 3], false],
    ['an array and an object', [], {}, false],
    ['an object and null', {}, null, false],
    ['equal objects in a different key order', { a: 1, b: { c: 2 } }, { b: { c: 2 }, a: 1 }, true],
    ['objects with a different value', { a: 1 }, { a: 2 }, false],
    ['objects with different keys', { a: 1 }, { b: 1 }, false],
    ['objects where one holds an extra key', { a: 1 }, { a: 1, b: 2 }, false],
    ['an object with an undefined key and one without it', { a: 1, b: undefined }, { a: 1 }, true],
    ['an undefined key against a defined one', { a: undefined }, { a: 1 }, false],
  ])('should judge %s', (_label, left, right, expected) => {
    // Act
    const actual = sameConfigValue(left, right);

    // Assert
    should(actual).equal(expected);
  });
});

describe('editConfigText — what survives an edit', () => {
  const TEXT = `# the owner's header
a: 1 # same line a
# own line before b
b:
  x: 1 # same line x
  y: 2
list:
  - one # c1
  - two # c2
  - three
`;
  const CURRENT = { a: 1, b: { x: 1, y: 2 }, list: ['one', 'two', 'three'] };

  it('should keep every comment, own-line and same-line, when one scalar changes', () => {
    // Arrange
    const input = { ...CURRENT, b: { x: 5, y: 2 } };

    // Act
    const actual = editConfigText(TEXT, input, CURRENT, MODELINE);

    // Assert
    should(actual).containEql("# the owner's header");
    should(actual).containEql('a: 1 # same line a');
    should(actual).containEql('# own line before b');
    should(actual).containEql('  x: 5 # same line x');
    should(actual).containEql('  - one # c1');
    should(actual).containEql('  - two # c2');
    should(meaningOf(actual)).deepEqual(input);
  });

  it('should keep the order of the keys the owner wrote', () => {
    // Arrange
    const input = { list: CURRENT.list, b: CURRENT.b, a: 9 };

    // Act
    const actual = editConfigText(TEXT, input, CURRENT, MODELINE);

    // Assert
    const order = ['\na: 9', '\nb:', '\nlist:'].map(part => actual.indexOf(part));
    should(order.every(index => index >= 0)).be.true();
    should(order).deepEqual([...order].sort((left, right) => left - right));
  });

  it('should rewrite only the key that changed, leaving the rest of the text byte for byte', () => {
    // Arrange
    const input = { ...CURRENT, a: 2 };

    // Act
    const actual = editConfigText(TEXT, input, CURRENT, MODELINE);

    // Assert
    const unchanged = TEXT.split('\n').filter(line => !line.startsWith('a:'));
    for (const line of unchanged) should(actual).containEql(line);
    should(actual).containEql('a: 2 # same line a');
  });

  it('should not write a key whose value is already what its default means', () => {
    // Arrange — `mode` is absent from the file because its default is already `auto`
    const existing = 'a: 1\n';
    const current = { a: 1, mode: 'auto' };
    const input = { a: 1, mode: 'auto' };

    // Act
    const actual = editConfigText(existing, input, current, MODELINE);

    // Assert
    should(actual).not.containEql('mode');
  });

  it('should write a key whose value differs from its default', () => {
    // Arrange
    const existing = 'a: 1\n';

    // Act
    const actual = editConfigText(existing, { a: 1, mode: 'skip' }, { a: 1, mode: 'auto' }, MODELINE);

    // Assert
    should(meaningOf(actual)).deepEqual({ a: 1, mode: 'skip' });
  });

  it('should delete a key the target no longer has, and keep its neighbours comments', () => {
    // Arrange
    const input = { a: 1, b: { x: 1 }, list: CURRENT.list };

    // Act
    const actual = editConfigText(TEXT, input, CURRENT, MODELINE);

    // Assert
    should(meaningOf(actual)).deepEqual(input);
    should(actual).not.containEql('y: 2');
    should(actual).containEql('x: 1 # same line x');
  });

  it('should delete a whole top-level key', () => {
    // Arrange
    const input = { a: 1, list: CURRENT.list };

    // Act
    const actual = editConfigText(TEXT, input, CURRENT, MODELINE);

    // Assert
    should(meaningOf(actual)).deepEqual(input);
  });

  it('should skip a target key whose value is undefined, and keep a key that is not a string', () => {
    // Arrange
    const existing = 'a: 1\n1: numeric key\n';

    // Act
    const actual = editConfigText(existing, { a: 1, b: undefined }, { a: 1 }, MODELINE);

    // Assert
    should(actual).containEql('numeric key');
    should(actual).not.containEql('b:');
  });

  it('should change nothing in the body when the target means what the file already means', () => {
    // Act
    const actual = editConfigText(TEXT, CURRENT, CURRENT, MODELINE);

    // Assert
    should(actual.split('\n').slice(2).join('\n')).equal(TEXT);
  });

  it('should write a number as the number, not a string', () => {
    // Act
    const actual = editConfigText('a: 1\n', { a: 42 }, { a: 1 }, MODELINE);

    // Assert
    should(meaningOf(actual)).deepEqual({ a: 42 });
  });

  it('should write the string off back as a string that reads as one', () => {
    // Act
    const actual = editConfigText('a: 1\n', { a: 1, provider: 'off' }, { a: 1 }, MODELINE);

    // Assert
    should(meaningOf(actual)).deepEqual({ a: 1, provider: 'off' });
  });
});

describe('an edit through a YAML alias changes the named key alone', () => {
  const edited = (text: string, change: Record<string, unknown>) => {
    const now = meaningOf(text) as Record<string, unknown>;
    return editConfigText(text, { ...now, ...change }, now, undefined);
  };

  it('should keep the value of a key that aliases the edited one, and the comments of both', () => {
    const actual = edited('# top\na: &x true # first\nb: *x # second\n', { a: false });
    should(actual).equal('# top\na: &x false # first\nb: true # second\n');
  });

  it('should write out only what the edit needs: an edit that touches no anchor keeps every alias', () => {
    const actual = edited('a: &x [1, 2]\nb: *x\nc: 1\n', { c: 2 });
    should(actual).equal('a: &x [ 1, 2 ]\nb: *x\nc: 2\n');
  });

  it('should write an aliased mapping out in flow style, and leave the aliases of every other anchor', () => {
    const actual = edited('a: &x\n  k: 1\n  l: [2]\nb: *x # mine\nc: &y 5\nd: *y\n', { a: { k: 9, l: [2] } });
    should(actual).equal('a: &x\n  k: 9\n  l: [ 2 ]\nb: { k: 1, l: [ 2 ] } # mine\nc: &y 5\nd: *y\n');
  });

  it('should treat an alias used as a key as the key it names, and refuse one that repeats a key', () => {
    should(meaningOf(edited('a: &k name\n*k : 1\n', { name: 2 }))).deepEqual({ a: 'name', name: 2 });
    should(meaningOf(edited('a: &k name\n*k : 1\n', { name: undefined }))).deepEqual({ a: 'name' });
    should(meaningOf(setConfigKey('a: &k name\n*k : 1\n', 'name', undefined))).deepEqual({ a: 'name' });
    const twice = readConfigText('t: { &k use: true, *k : true }\n');
    should(twice.ok).be.false();
    if (!twice.ok) should(twice.errors[0]?.message).containEql('written twice');
  });

  it('should refuse to write out aliases nested past the depth a file may have, never overflow', () => {
    const deep = (inner: string) => `${'['.repeat(200)}${inner}${']'.repeat(200)}`;
    const text = `a: &x ${deep('1')}\nb: &y ${deep('*x')}\nc: *y\n`;
    const now = meaningOf(text) as Record<string, unknown>;
    should(() => editConfigText(text, { ...now, b: 1 }, now, undefined)).throw();
  });

  it('should cost about the same for a long text over many lines, aliased or written far down', () => {
    const nest = Array.from({ length: 240 }, (_, level) => `${' '.repeat(level + 1)}k:\n`).join('');
    const at = ' '.repeat(241);
    const block = `a: &x |\n${'  x\n'.repeat(5_000)}q:\n${nest}${at}l: *x\n${at}m: *x\n`;
    const quoted = `z: 1\nq:\n${nest}${at}l: "${'x\\n'.repeat(5_000)}"\n`;
    const now = meaningOf(block) as { q: unknown };
    const through = edited(block, { a: 1 });
    should(meaningOf(through)).deepEqual({ a: 1, q: now.q });
    should(through.length).be.below(4 * block.length);
    should(edited(quoted, { z: 2 }).length).be.below(4 * quoted.length);
  });

  it('should cost about what the edit costs in a file that aliases a long list far down (it once took seconds)', () => {
    // Arrange: 5,000 items aliased twice, 240 levels down; written out in block style that was 5 MB of indentation.
    const nest = Array.from({ length: 240 }, (_, level) => `${' '.repeat(level + 1)}k:\n`).join('');
    const text = `z: 1\na: &x\n${'  - 1\n'.repeat(5_000)}q:\n${nest}${' '.repeat(241)}l: *x\n${' '.repeat(241)}m: *x\n`;
    // Act: an edit that meets no anchor, and one that does.
    const apart = edited(text, { z: 2 });
    const through = edited(text, { a: [1] });
    // Assert: by size, never by a clock.
    should(apart).containEql('l: *x\n').and.containEql('m: *x\n');
    should(apart.length).be.below(2 * text.length);
    should(through.length).be.below(2 * text.length);
  });

  it('should survive an anchor the edit replaces or removes, one nested in another, and one name set twice', () => {
    should(meaningOf(edited('a: &x [1]\nb: *x\n', { a: 5 }))).deepEqual({ a: 5, b: [1] });
    should(meaningOf(edited('a: &x [1]\nb: *x\n', { a: undefined }))).deepEqual({ b: [1] });
    should(meaningOf(edited('a: &x 1\nb: &y { k: *x }\nc: *y\n', { b: { k: 2 } }))).deepEqual({
      a: 1,
      b: { k: 2 },
      c: { k: 1 },
    });
    should(meaningOf(edited('a: &x 1\nb: &x 2\nc: *x\n', { b: [3] }))).deepEqual({ a: 1, b: [3], c: 2 });
  });

  it('should hold for setConfigKey too, set and removed', () => {
    const text = 'a: &x 1\nb: &x 2\nc: *x\n';
    should(meaningOf(setConfigKey(text, 'b', 3))).deepEqual({ a: 1, b: 3, c: 2 });
    should(meaningOf(setConfigKey(text, 'b', undefined))).deepEqual({ a: 1, c: 2 });
    should(setConfigKey(text, 'a', 9)).equal('a: 9\nb: &x 2\nc: *x\n');
  });

  it('should keep the aliases of a file whose written-out text would pass the cap', () => {
    const long = 'x'.repeat(135_000);
    const actual = edited(`a: &x ${long}\nb: *x\nd: 1\n`, { d: 2 });
    should(actual).equal(`a: &x ${long}\nb: *x\nd: 2\n`);
  });
});

describe('editConfigText — sequences are edited item by item', () => {
  const TEXT = 'list:\n  - one # c1\n  - two # c2\n  - three # c3\n';
  const CURRENT = { list: ['one', 'two', 'three'] };

  it('should append an item without touching the others comments', () => {
    // Act
    const actual = editConfigText(TEXT, { list: ['one', 'two', 'three', 'four'] }, CURRENT, MODELINE);

    // Assert
    should(actual).containEql('- one # c1');
    should(actual).containEql('- two # c2');
    should(actual).containEql('- three # c3');
    should(meaningOf(actual)).deepEqual({ list: ['one', 'two', 'three', 'four'] });
  });

  it('should shrink a sequence, keeping the first items comments', () => {
    // Act
    const actual = editConfigText(TEXT, { list: ['one'] }, CURRENT, MODELINE);

    // Assert
    should(actual).containEql('- one # c1');
    should(actual).not.containEql('two');
    should(meaningOf(actual)).deepEqual({ list: ['one'] });
  });

  it('should replace one item in place, keeping every other items comment and its own', () => {
    // Act
    const actual = editConfigText(TEXT, { list: ['one', 'TWO', 'three'] }, CURRENT, MODELINE);

    // Assert
    should(actual).containEql('- one # c1');
    should(actual).containEql('- TWO # c2');
    should(actual).containEql('- three # c3');
  });

  it('should edit inside an item that is itself a mapping', () => {
    // Arrange
    const existing = 'servers:\n  - name: a # first\n    port: 1\n  - name: b # second\n    port: 2\n';
    const current = {
      servers: [
        { name: 'a', port: 1 },
        { name: 'b', port: 2 },
      ],
    };
    const input = {
      servers: [
        { name: 'a', port: 1 },
        { name: 'b', port: 3 },
      ],
    };

    // Act
    const actual = editConfigText(existing, input, current, MODELINE);

    // Assert
    should(actual).containEql('name: a # first');
    should(actual).containEql('name: b # second');
    should(meaningOf(actual)).deepEqual(input);
  });

  it('should compare against an empty list when the default is not a list', () => {
    // Arrange
    const existing = 'list:\n  - one\n';

    // Act
    const actual = editConfigText(existing, { list: ['one', 'two'] }, {}, MODELINE);

    // Assert
    should(meaningOf(actual)).deepEqual({ list: ['one', 'two'] });
  });

  it('should write a sequence in whole where the file has a scalar', () => {
    // Act
    const actual = editConfigText('n: 1\n', { n: [1, 2] }, { n: 1 }, MODELINE);

    // Assert
    should(meaningOf(actual)).deepEqual({ n: [1, 2] });
  });
});

describe('editConfigText — a value changes shape', () => {
  it('should replace a scalar with a mapping', () => {
    // Act
    const actual = editConfigText('a: scalar\n', { a: { k: 1 } }, { a: 'scalar' }, MODELINE);

    // Assert
    should(meaningOf(actual)).deepEqual({ a: { k: 1 } });
  });

  it('should replace a mapping with a scalar', () => {
    // Act
    const actual = editConfigText('a:\n  k: 1\n', { a: 5 }, { a: { k: 1 } }, MODELINE);

    // Assert
    should(meaningOf(actual)).deepEqual({ a: 5 });
  });

  it('should replace a sequence with a scalar', () => {
    // Act
    const actual = editConfigText('q:\n  - 1\n', { q: 'x' }, { q: [1] }, MODELINE);

    // Assert
    should(meaningOf(actual)).deepEqual({ q: 'x' });
  });

  it('should add a nested mapping and a list that the file did not have', () => {
    // Act
    const actual = editConfigText('a: 1\n', { a: 1, nested: { k: 1 }, arr: [1] }, { a: 1 }, MODELINE);

    // Assert
    should(meaningOf(actual)).deepEqual({ a: 1, nested: { k: 1 }, arr: [1] });
  });

  it('should edit into a mapping the default knows nothing about', () => {
    // Act
    const actual = editConfigText('b:\n  x: 1 # keep\n', { b: { x: 2 } }, {}, MODELINE);

    // Assert
    should(actual).containEql('x: 2 # keep');
  });
});

describe('editConfigText — the file itself', () => {
  it('should write a new file, modeline first', () => {
    // Act
    const actual = editConfigText(undefined, { a: 1 }, {}, MODELINE);

    // Assert
    should(actual.startsWith(`${MODELINE}\n`)).be.true();
    should(meaningOf(actual)).deepEqual({ a: 1 });
  });

  it('should write an empty mapping for an existing empty file', () => {
    // Act
    const actual = editConfigText('', { a: 1 }, {}, MODELINE);

    // Assert
    should(meaningOf(actual)).deepEqual({ a: 1 });
  });

  it('should replace an existing text that does not parse, whole', () => {
    // Arrange
    const existing = '# my notes\na: [unclosed\nb: 2\n';

    // Act
    const actual = editConfigText(existing, { a: 1 }, {}, MODELINE);

    // Assert
    should(meaningOf(actual)).deepEqual({ a: 1 });
    should(actual).not.containEql('unclosed');
    should(actual).not.containEql('my notes');
  });

  it('should replace an existing text with a key written twice, whole, as it does any text that does not parse', () => {
    // Act
    const actual = editConfigText('# my notes\na: 1\na: 2\n', { a: 3 }, {}, MODELINE);

    // Assert
    should(meaningOf(actual)).deepEqual({ a: 3 });
    should(actual).not.containEql('my notes');
  });

  it('should replace an existing text that is not a mapping', () => {
    // Act
    const actual = editConfigText('- x\n- y\n', { a: 1 }, {}, MODELINE);

    // Assert
    should(meaningOf(actual)).deepEqual({ a: 1 });
  });

  it('should add the modeline once, above the owners own comment', () => {
    // Arrange
    const existing = '# my notes\na: 1\n';

    // Act
    const actual = editConfigText(existing, { a: 2 }, { a: 1 }, MODELINE);

    // Assert
    should(occurrences(actual, 'yaml-language-server:')).equal(1);
    should(actual.indexOf(MODELINE)).be.below(actual.indexOf('# my notes'));
  });

  it('should not add the modeline again when the file already has one', () => {
    // Arrange
    const existing = `${MODELINE}\n\na: 1\n`;

    // Act
    const actual = editConfigText(existing, { a: 2 }, { a: 1 }, MODELINE);

    // Assert
    should(occurrences(actual, 'yaml-language-server:')).equal(1);
  });

  it('should not add the modeline again when it sits directly above the first key', () => {
    // Arrange
    const existing = `${MODELINE}\na: 1\n`;

    // Act
    const actual = editConfigText(existing, { a: 2 }, { a: 1 }, MODELINE);

    // Assert
    should(occurrences(actual, 'yaml-language-server:')).equal(1);
    should(meaningOf(actual)).deepEqual({ a: 2 });
  });

  it('should keep the modeline when the edit removes the first key it sat above', () => {
    // Arrange
    const existing = `${MODELINE}\na: 1\nb: 2\n`;

    // Act
    const actual = editConfigText(existing, { b: 2, c: 3 }, { a: 1, b: 2 }, MODELINE);

    // Assert
    should(actual.startsWith(MODELINE)).be.true();
    should(occurrences(actual, 'yaml-language-server:')).equal(1);
    should(meaningOf(actual)).deepEqual({ b: 2, c: 3 });
  });

  it('should find a modeline below a comment or two, within the first lines of the file', () => {
    // Arrange
    const existing = `# owner note\n# another\n${MODELINE}\na: 1\n`;

    // Act
    const actual = editConfigText(existing, { a: 2 }, { a: 1 }, MODELINE);

    // Assert
    should(occurrences(actual, 'yaml-language-server:')).equal(1);
    should(actual).containEql('# owner note');
  });

  it('should keep a modeline of the owner’s own, directly above the first key, without adding ours', () => {
    // Arrange
    const existing = '# yaml-language-server: $schema=https://example.com/mine.json\na: 1\n';

    // Act
    const actual = editConfigText(existing, { a: 2 }, { a: 1 }, MODELINE);

    // Assert
    should(occurrences(actual, 'yaml-language-server:')).equal(1);
    should(actual).containEql('https://example.com/mine.json');
  });

  it('should add the modeline once however many times the file is edited', () => {
    // Act
    const first = editConfigText(undefined, { a: 1 }, {}, MODELINE);
    const second = editConfigText(first, { a: 2 }, { a: 1 }, MODELINE);
    const third = editConfigText(second, { a: 3 }, { a: 2 }, MODELINE);

    // Assert
    should(occurrences(third, 'yaml-language-server:')).equal(1);
    should(meaningOf(third)).deepEqual({ a: 3 });
  });

  it('should keep a modeline the owner pointed somewhere else', () => {
    // Arrange
    const existing = '# yaml-language-server: $schema=./mine.json\n\na: 1\n';

    // Act
    const actual = editConfigText(existing, { a: 2 }, { a: 1 }, MODELINE);

    // Assert
    should(actual).containEql('$schema=./mine.json');
    should(actual).not.containEql('machine.json');
  });

  it('BG-007 should refresh a kernel modeline that points at another schema name, keeping the rest of the file', () => {
    // Arrange — an item written before collections published `<name>--item.json` points at the collection's old name.
    const old = '# yaml-language-server: $schema=../.schema/machine-old.json';
    const existing = `${old}\n# my notes\na: 1\n`;

    // Act
    const actual = editConfigText(existing, { a: 2 }, { a: 1 }, MODELINE);

    // Assert
    should(occurrences(actual, 'yaml-language-server:')).equal(1);
    should(actual).containEql(MODELINE);
    should(actual).not.containEql('machine-old.json');
    should(actual).containEql('# my notes');
    should(actual).containEql('a: 2');
  });

  it('BG-007 should refresh a nested kernel modeline written with more ../ steps, and leave a URL or a relative path alone', () => {
    // Arrange
    const nested = '# yaml-language-server: $schema=../../.schema/runtimes.json\na: 1\n';
    const remote = '# yaml-language-server: $schema=https://example.com/.schema/mine.json\na: 1\n';

    // Act
    const refreshed = editConfigText(nested, { a: 2 }, { a: 1 }, MODELINE);
    const kept = editConfigText(remote, { a: 2 }, { a: 1 }, MODELINE);

    // Assert
    should(refreshed).containEql(MODELINE);
    should(refreshed).not.containEql('runtimes.json');
    should(kept).containEql('https://example.com/.schema/mine.json');
    should(kept).not.containEql('machine.json');
  });

  it('should end the text with one newline', () => {
    // Act
    const actual = editConfigText(undefined, { a: 1 }, {}, MODELINE);

    // Assert
    should(actual.endsWith('\n')).be.true();
    should(actual.endsWith('\n\n')).be.false();
  });

  it('should not fold a long value across lines', () => {
    // Arrange
    const long = 'word '.repeat(60).trim();

    // Act
    const actual = editConfigText(undefined, { a: long }, {}, MODELINE);

    // Assert
    should(actual).containEql(long);
  });
});

/** The directive sentence, and the most directive lines a file may hold before it is refused unparsed. */
const DIRECTIVE_SENTENCE = 'a % directive line is not one YAML knows';
const DIRECTIVE_CAP = 64;
/** Far past the cap, small enough that time is irrelevant. */
const FLOOD_LINES = 1024;

describe('the % directive guard — this module pins it itself', () => {
  it('should refuse a flood of bare % lines in one fixed sentence at the first line past the cap, without parsing it', () => {
    // Arrange
    const flood = '%\n'.repeat(FLOOD_LINES);

    // Act
    const actual = readConfigText(flood);

    // Assert
    should(actual.ok).be.false();
    if (actual.ok) return;
    should(actual.errors).deepEqual([
      { message: DIRECTIVE_SENTENCE, position: { line: DIRECTIVE_CAP + 1, column: 1 } },
    ]);
  });

  it('should count the lines of a flood in every line ending YAML knows', () => {
    // Act
    const crlf = readConfigText('%\r\n'.repeat(DIRECTIVE_CAP + 10));
    const cr = readConfigText('%\r'.repeat(DIRECTIVE_CAP + 10));

    // Assert
    for (const actual of [crlf, cr]) {
      should(actual.ok).be.false();
      if (!actual.ok)
        should(actual.errors[0]).deepEqual({
          message: DIRECTIVE_SENTENCE,
          position: { line: DIRECTIVE_CAP + 1, column: 1 },
        });
    }
  });

  it('should let a file that merely holds a % inside a value through the guard', () => {
    // Arrange
    const text = `${'a: "100%"\n'.repeat(1)}b: x%y\n${'#%\n'.repeat(DIRECTIVE_CAP + 10)}`;

    // Assert
    should(meaningOf(text)).deepEqual({ a: '100%', b: 'x%y' });
  });

  it('should refuse to set a key in a flood, in the same fixed sentence, without parsing it', () => {
    // Act
    const act = () => setConfigKey('%\n'.repeat(FLOOD_LINES), 'a', 1);

    // Assert
    should(act).throw(`the file does not parse: ${DIRECTIVE_SENTENCE}`);
  });

  it('should replace a flood whole when an edit is made to it, never parsing it', () => {
    // Act
    const actual = editConfigText('%\n'.repeat(FLOOD_LINES), { a: 1 }, {}, MODELINE);

    // Assert
    should(meaningOf(actual)).deepEqual({ a: 1 });
    should(actual).not.containEql('%\n');
  });
});

describe('readConfigTextToEdit', () => {
  it('should hand back the text itself as the base of an edit when it reads', () => {
    // Arrange
    const text = `${MODELINE}\na: 1\n# kept\nb: 2\n`;

    // Act
    const actual = readConfigTextToEdit(text);

    // Assert
    should(actual.base).equal(text);
    should(actual.read.ok).be.true();
    if (actual.read.ok) should(actual.read.read.value).deepEqual({ a: 1, b: 2 });
  });

  it('should read an empty file as an empty mapping with the text as its base', () => {
    // Act
    const actual = readConfigTextToEdit('');

    // Assert
    should(actual.base).equal('');
    should(actual.read.ok && actual.read.read.value).deepEqual({});
  });

  const WHOLE: Readonly<Record<string, { readonly text: () => string; readonly sentence: string }>> = {
    'a text over the size cap': {
      text: () => '#'.repeat(CONFIG_FILE_MAX_BYTES + 1),
      sentence: `the file is larger than the ${String(CONFIG_FILE_MAX_BYTES / 1024)} KiB a configuration file may be`,
    },
    'a flood of % directive lines': { text: () => '%\n'.repeat(131_072), sentence: DIRECTIVE_SENTENCE },
    'a text that does not parse': {
      text: () => 'a: "unclosed\n',
      sentence: 'a closing quote, bracket or brace is missing',
    },
    'a key written twice': { text: () => 'a: 1\na: 2\n', sentence: 'a key is written twice in the same mapping' },
  };
  for (const [shape, { text, sentence }] of Object.entries(WHOLE))
    it(`should have no base to edit, and say why in a fixed sentence, for ${shape}`, () => {
      // Act
      const actual = readConfigTextToEdit(text());

      // Assert
      should(actual.base).be.undefined();
      should(actual.read.ok).be.false();
      if (!actual.read.ok) should(actual.read.errors[0]?.message).equal(sentence);
    });

  it('should read the same errors as readConfigText does for the same text', () => {
    // Arrange
    const text = 'a: [unclosed\nb: 2\n';

    // Assert
    should(readConfigTextToEdit(text).read).deepEqual(readConfigText(text));
  });
});

describe('setConfigKey — a key is set and every other byte stays', () => {
  it('should set one key and keep the note above and every other key, with its comments, exactly as written', () => {
    // Arrange
    const text = '# top note\na: 1 # one\n\nb:\n  - x # item\n  - y\n';

    // Act
    const actual = setConfigKey(text, 'b', 5);

    // Assert
    should(actual).equal('# top note\na: 1 # one\n\nb: 5\n');
    should(setConfigKey(text, 'a', 2)).equal('# top note\na: 2\n\nb:\n  - x # item\n  - y\n');
  });

  it('should add a key that is not there, at the end', () => {
    // Act
    const actual = setConfigKey('a: 1\n', 'b', { c: [1, 2] });

    // Assert
    should(meaningOf(actual)).deepEqual({ a: 1, b: { c: [1, 2] } });
    should(actual.startsWith('a: 1\n')).be.true();
  });

  it('should remove a key when the value is undefined, and leave the rest', () => {
    // Act
    const actual = setConfigKey('a: 1 # one\nb: 2\nc: 3 # three\n', 'b', undefined);

    // Assert
    should(actual).equal('a: 1 # one\nc: 3 # three\n');
  });

  it('should make a mapping of an empty file', () => {
    // Assert
    should(meaningOf(setConfigKey('', 'a', 1))).deepEqual({ a: 1 });
  });

  it('should refuse a text that is not a mapping, and a text over the cap, in fixed sentences', () => {
    // Assert
    should(() => setConfigKey('- x\n- y\n', 'a', 1)).throw('the file is not a mapping of keys');
    should(() => setConfigKey('#'.repeat(CONFIG_FILE_MAX_BYTES + 1), 'a', 1)).throw(
      /^the file does not parse: the file is larger than the 256 KiB/u,
    );
  });
});

describe('clearYamlLogSwitches', () => {
  it('should delete LOG_TOKENS and LOG_STREAM from the given environment and leave the rest', () => {
    // Arrange
    const environment: Record<string, string | undefined> = { LOG_TOKENS: '1', LOG_STREAM: '2', HOME: '/h' };

    // Act
    clearYamlLogSwitches(environment);

    // Assert
    should(environment).deepEqual({ HOME: '/h' });
    should('LOG_TOKENS' in environment).be.false();
    should('LOG_STREAM' in environment).be.false();
  });

  it('should clear the process environment when no environment is given, and restore it after the test', () => {
    // Arrange
    const before = { tokens: process.env.LOG_TOKENS, stream: process.env.LOG_STREAM };
    process.env.LOG_TOKENS = '1';
    process.env.LOG_STREAM = '1';
    try {
      // Act
      clearYamlLogSwitches();

      // Assert
      should(process.env.LOG_TOKENS).be.undefined();
      should(process.env.LOG_STREAM).be.undefined();
    } finally {
      if (before.tokens === undefined) delete process.env.LOG_TOKENS;
      else process.env.LOG_TOKENS = before.tokens;
      if (before.stream === undefined) delete process.env.LOG_STREAM;
      else process.env.LOG_STREAM = before.stream;
    }
  });
});

describe('a caller may name its own larger cap (an item document is bigger than a config file)', () => {
  const big = `k: ${'x'.repeat(CONFIG_FILE_MAX_BYTES + 10)}\n`;

  it('the default cap refuses it, a cap that fits reads it, and a cap it exceeds refuses in the fixed sentence', () => {
    should(configTextTooLarge(big)).equal(true);
    should(configTextTooLarge(big, CONFIG_FILE_MAX_BYTES * 2)).equal(false);
    should(configTextTooLarge('é'.repeat(40), 60)).equal(true);
    should(configTextTooLarge('é'.repeat(20), 60)).equal(false);
    should(readConfigText(big).ok).equal(false);
    const read = readConfigText(big, CONFIG_FILE_MAX_BYTES * 2);
    should(read.ok && (read.read.value as { k: string }).k.length).equal(CONFIG_FILE_MAX_BYTES + 10);
    should(readConfigText(big, 100)).deepEqual({ ok: false, errors: [{ message: CONFIG_TOO_LARGE }] });
  });
});

describe('documentYaml — what show prints is what a patch reads back', () => {
  const tabsOf = (last: string) => ({
    title: 't',
    tabs: [
      { name: 'n', body: 'first' },
      { name: 'm', body: last },
    ],
  });
  /** What the CLI prints (the text and one newline), read back. */
  const roundTrip = (document: Record<string, unknown>) => meaningOf(`${documentYaml(document, ['h'])}\n`);

  it('keeps every trailing newline of the last value, and only the one newline stringify adds is dropped', () => {
    for (const last of ['a\n\n', '\n', 'a\n', 'a', '', '  x\n\n\n']) {
      const document = tabsOf(last);
      should(roundTrip(document)).deepEqual(document);
    }
    should(documentYaml({ a: 'x\n\n' }, [])).equal('\na: |+\n  x\n');
  });

  it('puts the header lines first as comments', () => {
    should(documentYaml({ a: 1 }, ['one', 'two'])).equal('# one\n# two\na: 1');
  });
});
