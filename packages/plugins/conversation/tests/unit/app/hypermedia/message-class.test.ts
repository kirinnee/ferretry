/**
 * THE CLASS OF THE BOX ROUND A MESSAGE IS CONVERSATION'S ALONE. The home page's card once had the same name, so every message of a ferret
 * was drawn as such a card: with a ground, a border and a shadow. Read here: every stylesheet of the repository but Conversation's.
 */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '../../../../../../..');
const NAME = 'fy-hm';
const NAMED = new RegExp(`\\.${NAME}(?![\\w-])`, 'u');

/** The selectors of `css` whose LAST step names the class: they style the box itself, not something inside it. */
function onTheBox(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//gu, '');
  return [...text.matchAll(/([^{};]+)\{/gu)]
    .map(([, prelude = '']) => prelude.trim())
    .filter(prelude => !prelude.startsWith('@') && NAMED.test(prelude))
    .flatMap(prelude => prelude.split(/,(?![^()]*\))/u))
    .map(selector => selector.trim())
    .filter(selector => NAMED.test(selector.split(/\s*[>+~]\s*|\s+(?![^()]*\))/u).at(-1) ?? ''));
}

/** The folders a tool writes: a built app holds Conversation's own rules, bundled with everybody else's. */
const WRITTEN = new Set(['node_modules', 'dist', 'build', 'coverage', 'prebuilt', 'bench-out', 'out']);
/** Whether `path` is a stylesheet somebody wrote, outside Conversation. */
const isAnothers = (path: string): boolean =>
  !path.startsWith('packages/plugins/conversation/') &&
  !path.split('/').some(folder => WRITTEN.has(folder) || folder.startsWith('.'));

describe('the class of the box round a message', () => {
  it('is the one the message is drawn with', () => {
    const prose = readFileSync(join(import.meta.dir, '../../../../app/hypermedia/hypermedia-prose.tsx'), 'utf8');
    expect(prose).toContain(`className={\`${NAME} `);
  });

  it('is told from a rule for something inside the box', () => {
    const css = `.a, .${NAME} { b: c } .x .${NAME}:hover { b: c } @media (width > 1px) { .b > .${NAME} { b: c } }
      .${NAME} .y { b: c } .${NAME}__head { b: c } .k :is(.m, .${NAME}) a[href]:not(.h) { b: c }`;
    expect(onTheBox(css)).toEqual([`.${NAME}`, `.x .${NAME}:hover`, `.b > .${NAME}`]);
  });

  it('is looked for in what somebody wrote, not in a built app', () => {
    const paths = [
      'packages/app/src/home/home.css',
      'packages/plugins/board/app/board.css',
      'packages/app/dist/assets/index-abc.css',
      'packages/app/build/index.css',
      'packages/app/coverage/base.css',
      'packages/cli/prebuilt/app/index.css',
      'packages/app/.cache/index.css',
      'packages/app/node_modules/durian-markdown/styles.css',
      'packages/plugins/conversation/app/hypermedia/dh-theme.css',
    ];
    expect(paths.filter(isAnothers)).toEqual(paths.slice(0, 2));
  });

  it('is styled by no stylesheet outside Conversation', () => {
    const sheets = [...new Bun.Glob('packages/**/*.css').scanSync({ cwd: root })].filter(isAnothers);
    expect(sheets).toContain('packages/app/src/home/home.css');
    expect(
      sheets.flatMap(path => onTheBox(readFileSync(join(root, path), 'utf8')).map(selector => `${path}: ${selector}`)),
    ).toEqual([]);
  });
});
