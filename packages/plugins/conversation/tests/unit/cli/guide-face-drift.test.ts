/**
 * `fy render guide face` has ONE source: docs/fy-face.md (its types: contract/face/types.ts and face.d.ts; its examples:
 * the starters). The CLI ships a copy in the binary (`guide-face-text.ts`, written by `tests/support/guide-text/generate-face.ts`);
 * this test fails the commit that lets a copy and its source disagree, and holds the guide to what a cheap model can read.
 */
import { describe, expect, test } from 'bun:test';
import { FACE_EXAMPLES_TEXT, FACE_GUIDE_TEXT, FACE_TYPES_TEXT } from '../../../cli/reading/guide-face-text.ts';
import { checkFace } from '../../../cli/reading/face-check.ts';
import { faceExamplesText, faceGuideModule, faceTypesText } from '../../support/guide-text/generate-face.ts';

const ROOT = new URL('../../../../../../', import.meta.url);
const read = async (path: string): Promise<string> => await Bun.file(new URL(path, ROOT)).text();
const DOC = await read('docs/fy-face.md');
const TYPES = await read('packages/plugins/conversation/contract/face/types.ts');
const DTS = await read('packages/plugins/conversation/contract/face/face.d.ts');
const SHIPPED = await read('packages/plugins/conversation/cli/reading/guide-face-text.ts');
const STARTERS = new Map<string, string>();
const LISTED = (await read('packages/app/src/face/kit/starters/starters.txt')).split(/\s+/u).filter(word => word !== '');
for (const name of LISTED)
  STARTERS.set(name, await read(`packages/app/src/face/kit/starters/${name}.html`));

describe('the shipped face guide equals its sources', () => {
  test('the doc, the types and the examples are exactly what the constants hold', () => {
    expect(FACE_GUIDE_TEXT).toBe(DOC);
    expect(FACE_TYPES_TEXT).toBe(faceTypesText(TYPES, DTS));
    expect(FACE_EXAMPLES_TEXT).toBe(faceExamplesText(STARTERS));
  });

  test('guide-face-text.ts is byte-for-byte what the generator writes', () => {
    expect(SHIPPED).toBe(faceGuideModule({ guide: DOC, types: TYPES, dts: DTS, starters: STARTERS }));
  });

  test('a one-word edit of the doc is drift', () => {
    const edited = DOC.replace('A face that works', 'A face that worked');
    expect(edited).not.toBe(DOC);
    expect(faceGuideModule({ guide: edited, types: TYPES, dts: DTS, starters: STARTERS })).not.toBe(SHIPPED);
  });
});

describe('the one list of starters (starters.txt)', () => {
  test('the guide names exactly the starters on the list, and the examples hold exactly those', () => {
    const named = /has ([^\n]*)\./u.exec(DOC.slice(DOC.indexOf('## Starters')))?.[1] ?? '';
    expect([...named.matchAll(/`([a-z]+)` \(/gu)].map(one => one[1])).toEqual(LISTED);
    expect([...FACE_EXAMPLES_TEXT.matchAll(/^## ([a-z]+)\.html$/gmu)].map(one => one[1])).toEqual(LISTED);
  });
});

describe('the guide', () => {
  test('is one page a cheap model reads whole: at most 6,000 characters', () => {
    expect(DOC.length).toBeLessThanOrEqual(6000);
  });

  test('names every word of the language, and the types name them too', () => {
    for (const word of ['face', 'state', 'tap', 'key', 'every', 'glide', 'steady', 'open', 'close', 'go']) {
      expect(DOC).toContain(`\`${word}(`);
      expect(FACE_TYPES_TEXT).toMatch(new RegExp(`declare function ${word}[<(]`, 'u'));
    }
  });

  test('says what a face does NOT get, and what to do instead', () => {
    expect(DOC).toContain('Not given');
    expect(DOC).toContain('Write your own headline from name, state and minutes');
    for (const missing of ['document', 'React', 'fetch', 'text field']) expect(DOC).toContain(missing);
  });

  test('says in one line that a gradient is named in the attribute, never in CSS', () => {
    expect(DOC).toContain('fill="url(#sky)"');
    expect(DOC).toMatch(/never in `style` or CSS/u);
  });

  test('names the starters and their topic, and our colours', () => {
    expect(DOC).toContain('fy render guide face-examples');
    for (const colour of ['--fg', '--bg', '--surface', '--accent']) expect(DOC).toContain(`var(${colour})`);
  });

  test('carries no fy-render fence opener, and no address', () => {
    expect(DOC).not.toMatch(/^\s*(`{3,}|~{3,})fy-render\s*$/mu);
    expect(DOC).not.toMatch(/https?:/u);
  });

  test('its first example is a face that passes its own check', () => {
    const first = /```\n(<!-- fy face 1 -->[\s\S]*?)```/u.exec(DOC)?.[1];
    expect(first).toBeDefined();
    expect(checkFace(first as string).filter(finding => finding.level === 'error')).toEqual([]);
  });
});
