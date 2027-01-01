/**
 * WHAT DURIAN READS IS DRAWN, a part that a release adds too: nobody has to name it. So this file is red when the lock names another release, and asks
 * ONE thing of it: does a part fetch, run, set HTML or lead the page away? The page's policy refuses a picture, a film, a frame and a script of the web, but a daemon may stand at any
 * address, so a fetch is refused by nobody but the reader of this file.
 */
import { describe, expect, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { PART_NAMES } from 'durian-markdown';
import { DRAWN_PART_WORDS, opensDrawnFence } from '@ferretry/std/drawn-parts';
import { HYPERMEDIA_PARTS } from '../../../../app/hypermedia/parts.tsx';
import { LATE_PARTS } from '../../../../app/vite-durian.ts';
import { durianPartsModule } from '../../../support/durian-parts/generate.ts';
import { mustRead } from './must-read.ts';

const root = dirname(
  createRequire(join(import.meta.dir, '../../../../package.json')).resolve('durian-markdown/package.json'),
);
const src = join(root, 'src');
const parts = join(src, 'parts');

/**
 * The commit whose parts were read for {@link DOORS}: two commits may carry one version number. Another one: read what is new in the files named by the row below, write its
 * doors down, then move this.
 */
const READ = 'f36fcfe18af1bc735b060ece4557112b63b88ce4';

/**
 * What a file that draws or reads a part does beside drawing from the text, and why it may. A file that is not here does none of it. To add one is the decision: a part that
 * asks the web for something, or runs what a text says, is not written down but taken out in `app/vite-durian.ts`.
 */
const DOORS: Readonly<Record<string, readonly string[]>> = {
  // A file to download is asked of the ferret's own folder (`use-media.ts`); an address of the web is refused before this.
  'parts/downloads/media-fetch.ts': ['fetch'],
  // It asks the page's OWN address for its policy, and the reader of a PDF comes from the app's own files.
  'parts/pdf/view.tsx': ['fetch', 'loads pdfjs-dist/build/pdf.min.mjs', 'loads pdfjs-dist/build/pdf.worker.min.mjs'],
  // The page of an interactive part: words that its script may not say. Its one import here goes to `held-engines.ts`.
  'core/interactive.ts': ['EventSource', 'WebSocket', 'XMLHttpRequest', 'fetch', 'sendBeacon'],
  // Pieces of the package itself, loaded when they are drawn.
  'engine/render/three-host.tsx': ['loads ./three'],
  'react/markdown.tsx': ['loads ../parts/gallery/open-image'],
  'ui/anim.tsx': ['loads ./anim3d'],
  // Drawing libraries, from the app's own files.
  'parts/graph/view.tsx': ['loads cytoscape'],
  'parts/lottie/view.tsx': ['loads lottie-web/build/player/lottie_light'],
  'parts/map/map-globe.tsx': ['loads three'],
  'parts/map/view.tsx': ['loads ./map-globe'],
  'parts/video/stream.ts': ['loads ./hls-light'],
};
const DOOR =
  /\b(fetch)\(|\b(XMLHttpRequest|WebSocket|EventSource|sendBeacon|innerHTML|outerHTML|insertAdjacentHTML|dangerouslySetInnerHTML|srcDoc|importScripts)\b|\b(new (?:Shared)?Worker|new Function|eval)\(|(<(?:iframe|script|object|embed))(?=[\s/])|\b(window\.open|location\.(?:assign|replace))\(|\b(location)(?:\.href)?\s*=(?!=)|\bimport\("([^"]+)"\)(?!\.[A-Z])/gu;
/** What a file takes from another of the package: `import \u2026 from "./x"`, `export \u2026 from` and `import("./x")`. */
const TAKES = /(?:\bfrom\s*|\bimport\s*\(?\s*)"(\.[^"]+)"/gu;

const withoutComments = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$|\s\/\/ .*$/gmu, '');
const doorsOf = (text: string): readonly string[] =>
  [
    ...new Set(
      [...withoutComments(text).matchAll(DOOR)].map(([, asks, word, runs, tag, opens, leads, loads]) =>
        loads === undefined ? (asks ?? word ?? runs ?? tag ?? opens ?? leads ?? '') : `loads ${loads}`,
      ),
    ),
  ].sort();
/** Every file `first` are made of: themselves, and what each takes, however far. `read` answers nothing for a path that is no file. */
function filesOf(first: readonly string[], read: (path: string) => string | undefined): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  const next = [...first];
  for (let path = next.pop(); path !== undefined; path = next.pop()) {
    if (found.has(path)) continue;
    const text = read(path);
    if (text === undefined) continue;
    found.set(path, text);
    for (const [, taken = ''] of withoutComments(text).matchAll(TAKES)) {
      const at = join(dirname(path), taken);
      next.push(at, ...['.ts', '.tsx', '/index.ts', '/index.tsx'].map(end => at + end));
    }
  }
  return found;
}
const onDisk = (path: string): string | undefined =>
  /\.tsx?$/u.test(path) && existsSync(join(src, path)) ? readFileSync(join(src, path), 'utf8') : undefined;
/** What the page and the worker take of the core: the reader, and what draws a document, a chart, an animation and a diagram. */
const CORE = ['document.ts', 'react/strict.tsx', 'react/chart.tsx', 'react/animation.tsx', 'react/diagram.tsx'];
/** What the page or the worker asks a part's folder for. */
const ENTRIES = ['part.ts', 'view.tsx', 'inline.ts', 'inline-view.tsx'];
const partFiles = (): ReadonlyMap<string, string> =>
  filesOf(
    [...CORE, ...readdirSync(join(src, 'parts')).flatMap(name => ENTRIES.map(entry => `parts/${name}/${entry}`))],
    onDisk,
  );

describe('a release of Durian', () => {
  it('is the commit whose parts were read: does a new one fetch, run or set HTML?', () => {
    const own = JSON.parse(readFileSync(join(import.meta.dir, '../../../../package.json'), 'utf8')) as {
      readonly dependencies: Readonly<Record<string, string>>;
    };
    expect(own.dependencies['durian-markdown']?.split('#')[1]).toBe(READ);
    expect(readFileSync(join(import.meta.dir, '../../../../../../../bun.lock'), 'utf8')).toContain(
      `durian-markdown@github:ProtoDurian/durian-markdown#${READ.slice(0, 7)}`,
    );
  });

  it('holds no part that fetches, runs, sets HTML or leads away but in the files written down here, each with its reason', () => {
    const files = partFiles();
    expect(
      CORE.filter(path => !files.has(path)),
      'entries that are gone',
    ).toEqual([]);
    expect(files.size, 'files read').toBeGreaterThan(420);
    const found = [...files].flatMap(([path, text]) => {
      const doors = doorsOf(text);
      return doors.length === 0 ? [] : [[path, doors] as const];
    });
    expect(Object.fromEntries(found)).toEqual(DOORS as Record<string, string[]>);
  });

  it('would be red for a made-up part that asks the web, in its first file or in one that it takes', () => {
    const package_: Readonly<Record<string, string>> = {
      'parts/postcard/view.tsx': 'import { stamp } from "./stamp";\nexport default () => stamp();',
      'parts/postcard/stamp.ts': 'import { post } from "../../kit/post";\nexport const stamp = () => post();',
      'kit/post.ts': 'export const post = () => fetch("https://example.com");',
    };
    const files = filesOf(['parts/postcard/view.tsx'], path => package_[path]);
    expect([...files.keys()].sort()).toEqual(Object.keys(package_).sort());
    expect([...files].filter(([, text]) => doorsOf(text).length > 0).map(([path]) => path)).toEqual(['kit/post.ts']);
  });

  it('sees every door', () => {
    for (const [text, door] of [
      ['await fetch(address)', 'fetch'],
      ['new WebSocket(url)', 'WebSocket'],
      ['box.innerHTML = text', 'innerHTML'],
      ['return <iframe src={url} />', '<iframe'],
      ['new Function(body)', 'new Function'],
      ['window.open(url)', 'window.open'],
      ['window.location.href = url', 'location'],
      ['location.assign(url)', 'location.assign'],
      ['await import("./other")', 'loads ./other'],
    ] as const)
      expect(doorsOf(text), text).toEqual([door]);
    expect(doorsOf('const t: import("../types").Spec = a; // fetch(x)')).toEqual([]);
  });
});

describe('what Durian reads is drawn', () => {
  it('every part has its drawing here, whatever a release adds', () => {
    // Text for another agent is no part of its own: it stands beside the one it follows.
    expect(PART_NAMES.filter(name => !(name in HYPERMEDIA_PARTS))).toEqual(['llm']);
    expect([...LATE_PARTS, 'references'].sort()).toEqual([...DRAWN_PART_WORDS, 'references'].sort());
  });

  it('and the Board and Voice know its word: the list they share is the installed release’s', () => {
    expect(
      readFileSync(join(import.meta.dir, '../../../../../../std/src/durian-parts.ts'), 'utf8'),
      'run `bun packages/plugins/conversation/tests/support/durian-parts/generate.ts`',
    ).toBe(durianPartsModule());
    // Boxes, whom a text is for, a list of sources nobody may have cited, and the one that reads files of a repository.
    expect(PART_NAMES.filter(name => !opensDrawnFence(name))).toEqual([
      ...['codewalk', 'tabs', 'accordion', 'columns', 'human', 'llm', 'references'],
    ]);
  });

  for (const name of DRAWN_PART_WORDS)
    it(`${name}: Durian’s own example is read as the part, not as code`, () => {
      const sample = readFileSync(join(parts, name, 'sample.md'), 'utf8');
      const blocks = mustRead(sample, 'p-').doc.blocks;
      expect(blocks.map(block => block.type as string)).toContain(name);
      expect(JSON.stringify(blocks)).not.toContain(`"lang":"${name}"`);
    });

  it('columns stand side by side, and what is in them is drawn', () => {
    const text = [':::columns widths=2:1', 'Long words.', '', '---', '', '```stats', 'Beds "30"', '```', ':::'].join(
      '\n',
    );
    const [columns, ...rest] = mustRead(text, 'p-').doc.blocks;
    expect(rest).toEqual([]);
    expect(columns).toMatchObject({
      type: 'columns',
      items: [{ body: [{ type: 'markdown' }] }, { body: [{ type: 'stats' }] }],
    });
  });
});
