/** D — the second Durian sheet lives under its own box and its own animation names, so it never redraws the chat's. */
import { describe, expect, it } from 'bun:test';
import { dirname, join } from 'node:path';
import { diffModule, scopedStyles } from '../../../scripts/vite-durian-diff.ts';

describe('scopedStyles', () => {
  const sheet = [
    '.dh-doc{color:red}',
    '.dh-doc[data-theme="dark"] .dh-x{color:blue}',
    ':root[data-theme="dark"] .dh-doc:not([data-theme="light"]){color:white}',
    ':root:not([data-theme="light"]) .dh-doc:not([data-theme="light"]){color:grey}',
    '.dh-doc-other{color:green}',
    '@keyframes blink{from{opacity:0}to{opacity:1}}',
    '@keyframes dh-fade{from{opacity:0}}',
    '.dh-doc .a{animation:blink 1s infinite}',
    '.dh-doc .b{animation-name:dh-fade;animation-duration:1s}',
    '.dh-doc .c{background:blink}',
  ].join('\n');
  const out = scopedStyles(sheet);

  it("puts every `.dh-doc` rule under the viewer's box and leaves another class alone", () => {
    expect(out).toContain('.fy-dh12 .dh-doc{color:red}');
    expect(out).toContain('.fy-dh12 .dh-doc[data-theme="dark"] .dh-x');
    expect(out).toContain('.dh-doc-other{');
    expect(out).not.toContain('.fy-dh12 .dh-doc-other');
  });

  it('takes light or dark from the box, not from the root of the page, which says it in another word here', () => {
    expect(out).toContain('.fy-dh12[data-theme="dark"] .dh-doc:not([data-theme="light"]){color:white}');
    expect(out).toContain('.fy-dh12:not([data-theme="light"]) .dh-doc:not([data-theme="light"]){color:grey}');
    expect(out).not.toContain(':root');
  });

  it('gives its animations names of their own, in the rule and where it is used', () => {
    expect(out).toContain('@keyframes fy12-blink{');
    expect(out).toContain('@keyframes fy12-dh-fade{');
    expect(out).toContain('animation:fy12-blink 1s infinite');
    expect(out).toContain('animation-name:fy12-dh-fade');
    // A word that is only the same as a name, in another property, stays.
    expect(out).toContain('background:blink');
  });
});

describe('the viewer has the whole package, in a copy of its own', () => {
  const app = join(import.meta.dir, '../../../../plugins/conversation/app/hypermedia');
  const viewer = join(app, 'md-diff.tsx');
  const fileOf = (source: string, importer: string, copied = false): string => {
    const found = diffModule(source, importer, copied);
    return found !== null && 'file' in found ? found.file : '';
  };
  const view = fileOf('durian-markdown/diff/view', viewer);
  const parts = fileOf('../react/index', join(dirname(view), 'view.tsx'), true);

  it('answers for the files of the viewer alone, never for a message', () => {
    expect(fileOf('durian-markdown', viewer)).toEndWith('/src/index.ts');
    expect(diffModule('durian-markdown', join(app, 'durian.ts'), false)).toBeNull();
    expect(diffModule('react', viewer, false)).toBeNull();
  });

  it('reads every part and the drawing engines from the package itself, with no stand-in', () => {
    expect(parts).toEndWith('/durian-markdown/src/react/index.tsx');
    expect(fileOf('../parts/generated/react', parts, true)).toEndWith('/src/parts/generated/react.tsx');
    expect(fileOf('./core/chart', join(dirname(parts), '../document.ts'), true)).toEndWith('/src/core/chart.ts');
  });

  it('leaves out only the libraries that play a file at an address, and says so when the package moved a file', () => {
    for (const library of ['pdfjs-dist/build/pdf.min.mjs', 'hls.js/light', 'lottie-web/build/player/lottie_light'])
      expect(diffModule(library, parts, true)).toHaveProperty('outside');
    expect(diffModule('katex', parts, true)).toBeNull();
    expect(() => diffModule('./gone', parts, true)).toThrow('is no file of the package');
  });
});
