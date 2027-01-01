import { describe, expect, it } from 'bun:test';
import { ownFences, readInteractive } from '../../../contract/interactive.ts';
import { INTERACTIVE_BLOCK_NAME } from '../../../contract/interactive-name.ts';

describe('one interactive part, read', () => {
  it('its page is the styles, the markup and the script, and its words for where it does not run are kept', () => {
    const body = [
      '@html',
      '<p id="n">0</p>',
      '',
      '@css',
      'p { margin: 0 }',
      '@script',
      'n.textContent = 1;',
      '@fallback',
      'It counts.',
    ];
    expect(readInteractive(body.join('\n'))).toEqual({
      ok: true,
      page: '<style>p { margin: 0 }</style><p id="n">0</p><script>n.textContent = 1;</script>',
      fallback: 'It counts.',
    });
  });

  it('markup alone is enough, and so is a script alone', () => {
    expect(readInteractive('@html\n<b>hi</b>')).toEqual({ ok: true, page: '<b>hi</b>', fallback: '' });
    expect(readInteractive('@script\nlet a = 1;')).toEqual({
      ok: true,
      page: '<script>let a = 1;</script>',
      fallback: '',
    });
  });

  it('a line that only begins like a section belongs to the one it stands in', () => {
    expect(readInteractive('@css\n@media print { p { color: red } }\n@html\n<p>@html here</p>')).toMatchObject({
      page: '<style>@media print { p { color: red } }</style><p>@html here</p>',
    });
  });

  for (const [name, body, reason] of [
    ['words before the first section', 'hello\n@html\n<p></p>', 'begins with a line @html'],
    ['nothing that could be shown', '@css\np {}', 'needs its markup under @html'],
    ['nothing at all', '', 'needs its markup under @html'],
    ['more than it may weigh', `@html\n${'é'.repeat(110_000)}`, 'at most 200 KiB'],
  ] as const)
    it(`says why it is no part: ${name}`, () => {
      const read = readInteractive(body);
      expect(read.ok).toBe(false);
      expect(read.ok ? '' : read.reason).toContain(reason);
    });
});

describe('which fences are ours', () => {
  const renamed = (text: string): string => {
    const lines = text.split('\n');
    ownFences(lines);
    return lines.join('\n');
  };

  it('one opened by exactly that word, its title kept, and no line moves', () => {
    expect(renamed('a\n```interactive title="Rain"\n@html\n```\nb')).toBe(
      `a\n\`\`\`${INTERACTIVE_BLOCK_NAME} title="Rain"\n@html\n\`\`\`\nb`,
    );
    expect(renamed('~~~interactive\n~~~')).toBe(`~~~${INTERACTIVE_BLOCK_NAME}\n~~~`);
  });

  it('not another word, and not one that is written inside another fence', () => {
    for (const text of [
      '```interactives\n```',
      '```Interactive\n```',
      '````markdown\n```interactive\n```\n````',
      'interactive',
    ])
      expect(renamed(text)).toBe(text);
  });
});
