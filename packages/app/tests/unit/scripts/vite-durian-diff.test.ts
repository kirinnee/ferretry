/** D — the second Durian sheet lives under its own box and its own animation names, so it never redraws the chat's. */
import { describe, expect, it } from 'bun:test';
import { scopedStyles } from '../../../scripts/vite-durian-diff.ts';

describe('scopedStyles', () => {
  const sheet = [
    '.dh-doc{color:red}',
    '.dh-doc[data-theme="dark"] .dh-x{color:blue}',
    ':root[data-theme="dark"] .dh-doc:not([data-theme="light"]){color:white}',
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
    expect(out).toContain(':root[data-theme="dark"] .fy-dh12 .dh-doc:not([data-theme="light"])');
    expect(out).toContain('.dh-doc-other{');
    expect(out).not.toContain('.fy-dh12 .dh-doc-other');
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
