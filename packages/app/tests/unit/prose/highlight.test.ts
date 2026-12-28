import { describe, it } from 'bun:test';
import hljs from 'highlight.js/lib/core';
import { createElement, Fragment } from 'react';
import should from 'should';
import { CodeBlock } from '../../../src/prose/code-block.tsx';
import { LATE_LANGUAGES } from '../../../src/prose/highlight-late.ts';
import {
  escapeHtml,
  fenceLanguage,
  highlightToHtml,
  isKnownLanguage,
  langFromPath,
} from '../../../src/prose/highlight.ts';
import { Markdown } from '../../../src/prose/markdown.tsx';
import { interact, mount } from '../../../src/testing/dom.ts';
import { settleUntil } from '../../../src/testing/settle.ts';

describe('escapeHtml', () => {
  it('should neutralise every character that could open a tag', () => {
    // Act
    const actual = escapeHtml('<script>a && b</script>');

    // Assert
    should(actual).equal('&lt;script&gt;a &amp;&amp; b&lt;/script&gt;');
  });
});

describe('isKnownLanguage', () => {
  it('should recognise the fence aliases the registry adds by hand', () => {
    // Act
    const actual = ['yml', 'toml', 'patch', 'txt', 'shell', 'console', 'sh-session'].map(isKnownLanguage);

    // Assert
    should(actual).deepEqual([true, true, true, true, true, true, true]);
  });

  it('should refuse a language nobody registered', () => {
    // Act
    const actual = isKnownLanguage('brainfuck');

    // Assert
    should(actual).be.false();
  });

  it('should refuse a missing language', () => {
    // Act
    const actual = isKnownLanguage();

    // Assert
    should(actual).be.false();
  });
});

describe('highlightToHtml', () => {
  it('should escape the source it tokenizes rather than passing markup through', () => {
    // Act
    const actual = highlightToHtml('const x = "<img src=x onerror=alert(1)>";', 'typescript');

    // Assert
    should(actual).not.containEql('<img');
    should(actual).containEql('&lt;img');
  });

  it('should answer nothing when no language was named', () => {
    // Act
    const actual = highlightToHtml('plain text');

    // Assert
    should(actual === null).be.true();
  });

  it('should answer nothing for an unregistered language', () => {
    // Act
    const actual = highlightToHtml('code', 'brainfuck');

    // Assert
    should(actual === null).be.true();
  });

  it('should refuse a blob too large to be worth tokenizing', () => {
    // Arrange
    const huge = 'x'.repeat(60_001);

    // Act
    const actual = highlightToHtml(huge, 'typescript');

    // Assert
    should(actual === null).be.true();
  });

  it('should fall back to plain text when the parser throws', () => {
    // Arrange
    const exploding = () => {
      throw new Error('parser gave up');
    };

    // Act
    const actual = highlightToHtml('const x = 1;', 'typescript', exploding);

    // Assert
    should(actual === null).be.true();
  });
});

describe('the late languages', () => {
  it('should know every one, and every alias its definition registers, before it is here', () => {
    // Act
    const names = Object.entries(LATE_LANGUAGES).flatMap(([name, definition]) => [
      name,
      ...(definition(hljs).aliases ?? []),
    ]);
    const actual = names.filter(name => !isKnownLanguage(name));

    // Assert
    should(names.length).be.above(20);
    should(actual).deepEqual([]);
  });

  it('should colour a block that is already on screen when they come, and hold its text all the time', async () => {
    // Arrange
    const code = 'let x = 1';
    const { container, unmount } = await mount(
      createElement(
        Fragment,
        null,
        createElement(CodeBlock, { code, lang: 'swift' }),
        createElement(Markdown, { text: ['~~~kotlin', code, '~~~'].join('\n') }),
      ),
    );
    const blocks = () => [...container.querySelectorAll('pre code')];
    const texts = () => blocks().map(block => block.textContent?.trim());

    try {
      // Act
      const before = texts();
      await settleUntil(
        () => container.querySelectorAll('pre .hljs-number').length === 2,
        () => `the colours of both blocks: ${container.innerHTML}`,
        interact,
      );

      // Assert
      should(before).deepEqual([code, code]);
      should(texts()).deepEqual([code, code]);
    } finally {
      await unmount();
    }
  });

  it('should colour and escape like any other', async () => {
    // Arrange
    const source = 'let x = "<b>"';

    // Act
    await settleUntil(() => highlightToHtml(source, 'swift') !== null, 'the late languages', interact);
    const actual = highlightToHtml(source, 'swift');

    // Assert
    should(actual).containEql('hljs-keyword');
    should(actual).containEql('&lt;b&gt;');
  });
});

describe('fenceLanguage', () => {
  it('should read the language a markdown fence declared', () => {
    // Act
    const actual = fenceLanguage('language-TS hljs');

    // Assert
    should(actual).equal('ts');
  });

  it('should answer nothing for a class list with no language', () => {
    // Act
    const actual = fenceLanguage('hljs');

    // Assert
    should(actual === undefined).be.true();
  });
});

describe('langFromPath', () => {
  it('should read the language from the extension, or the name Dockerfile, in any case', () => {
    should(langFromPath('src/app.tsx')).equal('typescript');
    should(langFromPath('src/mod.mts')).equal('typescript');
    should(langFromPath('a/b/Config.YAML')).equal('yaml');
    should(langFromPath('deploy/Dockerfile')).equal('dockerfile');
    should(langFromPath('C:\\code\\main.rs')).equal('rust');
    should(langFromPath('Sources/App.swift')).equal('swift');
  });

  it('should be plain text for anything it does not know, and never guess from content', () => {
    should(langFromPath('LICENSE')).be.undefined();
    should(langFromPath('notes.txt')).be.undefined();
    should(langFromPath('x.unknownext')).be.undefined();
    should(langFromPath(undefined)).be.undefined();
    should(langFromPath('')).be.undefined();
  });
});
