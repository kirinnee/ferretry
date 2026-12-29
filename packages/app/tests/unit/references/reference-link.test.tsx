/** What a proved reference looks like, for both readers: one table of icons, and the link that draws them (docs/reference-standard.md §4). */
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { AddressesStay } from '../../../src/links/own-pages.tsx';
import type { ResolvedReference } from '../../../src/references/grammar.ts';
import {
  REFERENCE_KINDS,
  type ReferenceKindName,
  referenceFace,
  referenceKindName,
} from '../../../src/references/reference-kinds.ts';
import { ReferenceLink } from '../../../src/references/reference-link.tsx';
import { ICONS } from '../../../src/shell/icons.tsx';

const inFerret = { daemonId: 'd1', sessionId: 's1' };
const surface = (kind: 'terminal' | 'browser' | 'phone' | 'attachment', key: string) =>
  ({ kind: 'surface', surface: kind, key, ...inFerret }) as const;

/** One proved reference of every kind, and how it is written. */
const EVERY: { readonly [Kind in ReferenceKindName]: readonly [ResolvedReference, string] } = {
  agent: [{ kind: 'agent', name: 'zelda', ...inFerret }, ':zelda'],
  file: [{ kind: 'file', path: 'src/boats.ts', line: 12 }, '@src/boats.ts:12'],
  task: [{ kind: 'task', id: 'F12' }, '&F12'],
  attention: [{ kind: 'attention', id: 'A3' }, '^A3'],
  topic: [{ kind: 'topic', id: 'A13' }, '#T13'],
  loop: [{ kind: 'loop', id: 'L4' }, '~L4'],
  project: [{ kind: 'project', handle: 'harbour', archived: false }, '+harbour'],
  skill: [{ kind: 'skill', name: 'summary' }, '/summary'],
  pull: [{ kind: 'pull', repo: 'octo/timetable', number: 118 }, '%pull:octo/timetable#118'],
  terminal: [surface('terminal', 'dev'), '%terminal:dev'],
  browser: [surface('browser', 'shop'), '%browser:shop'],
  phone: [surface('phone', 'pixel'), '%phone:pixel'],
  attachment: [surface('attachment', 'aaaaaaaaaa/prices.pdf'), 'prices.pdf'],
};
const KINDS = Object.keys(REFERENCE_KINDS) as ReferenceKindName[];

const drawn = (kind: ReferenceKindName, stays = false): string => {
  const [target, text] = EVERY[kind];
  const link = <ReferenceLink href="/there" proved={target} text={text} title="Open it" />;
  return renderToStaticMarkup(stays ? <AddressesStay>{link}</AddressesStay> : link);
};

/** The nodes lucide draws, as one path: what `shape` in `reference-kinds.ts` must be. */
const onePath = (svg: string): string =>
  [...svg.matchAll(/<(path|circle|rect|line|polyline) ([^>]*)>/gu)]
    .map(([, tag, written = '']) => {
      const at = Object.fromEntries(
        [...written.matchAll(/([\w-]+)="([^"]*)"/gu)].map(([, name, value]) => [name, value]),
      );
      const n = (name: string): number => Number(at[name]);
      if (tag === 'circle')
        return `M${n('cx') - n('r')} ${at.cy}a${at.r} ${at.r} 0 1 0 ${2 * n('r')} 0a${at.r} ${at.r} 0 1 0 ${-2 * n('r')} 0Z`;
      if (tag === 'rect') {
        const [r, w, h] = [n('rx'), n('width') - 2 * n('rx'), n('height') - 2 * n('rx')];
        const arc = (x: number, y: number): string => `a${r} ${r} 0 0 1 ${x} ${y}`;
        return `M${n('x') + r} ${at.y}h${w}${arc(r, r)}v${h}${arc(-r, r)}h${-w}${arc(-r, -r)}v${-h}${arc(r, -r)}Z`;
      }
      if (tag === 'line') return `M${at.x1} ${at.y1}L${at.x2} ${at.y2}`;
      if (tag === 'polyline') return `M${at.points}`;
      // A path of its own may begin with a small `m`; behind another one that would count from where that ended.
      return (at.d ?? '').replace(
        /^m(-?[\d.]+)[ ,]?(-?[\d.]+)([ ,]?)(?=(.?))/u,
        (_whole: string, x: string, y: string, _gap: string, next: string) =>
          `M${x} ${y}${/[\d.-]/u.test(next) ? 'l' : ''}`,
      );
    })
    .join('');

describe('the icon of each kind', () => {
  test('the one shape it is drawn as is the icon of the set, part for part', () => {
    for (const kind of KINDS) {
      const Glyph = ICONS[REFERENCE_KINDS[kind].icon];
      expect(REFERENCE_KINDS[kind].shape, kind).toBe(
        onePath(Glyph === undefined ? '' : renderToStaticMarkup(<Glyph />)),
      );
    }
  });

  test('every kind has one the app can draw, and no two kinds share one', () => {
    for (const kind of KINDS) expect(ICONS[REFERENCE_KINDS[kind].icon], kind).toBeDefined();
    expect(new Set(KINDS.map(kind => REFERENCE_KINDS[kind].icon)).size).toBe(KINDS.length);
  });

  test('a proved reference is drawn with the icon of its own kind, silent for a screen reader', () => {
    for (const kind of KINDS) {
      expect(referenceKindName(EVERY[kind][0])).toBe(kind);
      const html = drawn(kind);
      expect(html, kind).toContain(`data-reference-mark="${kind}"`);
      expect(html.match(/<svg/gu), kind).toHaveLength(1);
      expect(html, kind).toContain('aria-hidden="true"');
      expect(html, kind).toContain('href="/there"');
      expect(html, kind).toContain('title="Open it"');
    }
  });

  test('only the paw is a solid shape', () => {
    expect(KINDS.filter(kind => drawn(kind).includes('fill="currentColor"'))).toEqual(['agent']);
  });
});

describe('the words of a reference', () => {
  const said = (kind: ReferenceKindName, stays = false): string | undefined =>
    /aria-label="([^"]*)"/u.exec(drawn(kind, stays))?.[1];
  const seen = (html: string): string =>
    html.replace(/<span[^>]*data-reference-unsaid[^>]*>[^<]*<\/span>/gu, '').replace(/<[^>]+>/gu, '');

  /** The kinds whose sign says nothing the icon does not. */
  const NAMED: readonly ReferenceKindName[] = ['terminal', 'browser', 'phone', 'pull'];

  test('a terminal, a page, a phone and a pull request show their name, and a screen reader hears what they are', () => {
    expect(NAMED.map(kind => seen(drawn(kind)))).toEqual(['dev', 'shop', 'pixel', 'timetable#118']);
    expect(NAMED.map(kind => said(kind))).toEqual([
      'terminal dev',
      'browser page shop',
      'phone pixel',
      'pull request timetable#118',
    ]);
  });

  test('every other kind is seen as it is written, and needs no other words for a screen reader', () => {
    for (const kind of KINDS.filter(each => !NAMED.includes(each))) {
      expect(seen(drawn(kind)), kind).toBe(EVERY[kind][1].replace('&', '&amp;'));
      expect(said(kind), kind).toBeUndefined();
    }
  });

  test('the whole token stays in the page, so that is what is copied and found', () => {
    for (const kind of KINDS)
      expect(drawn(kind).replace(/<[^>]+>/gu, ''), kind).toBe(EVERY[kind][1].replace('&', '&amp;'));
  });

  test('in a text that is approved every letter of the token is in sight', () => {
    for (const kind of KINDS) {
      expect(seen(drawn(kind, true)), kind).toBe(EVERY[kind][1].replace('&', '&amp;'));
      expect(said(kind, true), kind).toBeUndefined();
    }
  });
});

describe('where a name may go on to the next line', () => {
  test('a short name never leaves its icon', () => {
    expect(referenceFace(':zelda', false)).toEqual({ unsaid: '', head: ':zelda', tail: '' });
    expect(referenceFace('%Terminal:dev', false)).toEqual({ unsaid: '%Terminal:', head: 'dev', tail: '' });
    expect(referenceFace('%merge:octo/demo#7', false)).toEqual({ unsaid: '%merge:octo/', head: 'demo#7', tail: '' });
  });

  test('a path may break after its first folder, and a long name after what fits beside the icon', () => {
    expect(referenceFace('@src/boats.ts:12', false)).toEqual({ unsaid: '', head: '@src/', tail: 'boats.ts:12' });
    const long = 'the-tide-tables-of-the-whole-harbour.pdf';
    expect(referenceFace(long, false)).toEqual({ unsaid: '', head: long.slice(0, 24), tail: long.slice(24) });
  });

  test('a skill keeps its slash and its name together', () => {
    expect(referenceFace('/summary', false)).toEqual({ unsaid: '', head: '/summary', tail: '' });
  });
});
