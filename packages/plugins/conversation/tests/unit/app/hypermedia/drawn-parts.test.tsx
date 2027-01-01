/**
 * THE PARTS DURIAN KEEPS IN FOLDERS OF THEIR OWN (`DRAWN_PART_WORDS`): each is drawn where its fence reads as the part, wherever it stands,
 * and is the code block it always was where it does not. One bad part never changes another part or the text around it.
 */
import { describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount, settleUntil } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { checkMessage } from '../../../../cli/reading/check.ts';
import { DRAWN_PART_WORDS } from '../../../../contract/durian-fences.ts';
import { mustRead } from './must-read.ts';
import { fixture, inShell } from './surface-fixture.tsx';

const FENCE = '`'.repeat(3);
const fence = (info: string, ...body: readonly string[]): string => [`${FENCE}${info}`, ...body, FENCE].join('\n');
const typesOf = (text: string): readonly string[] => mustRead(text, 'p-').doc.blocks.map(block => block.type);

/** One of each, and words its drawing shows. */
const PARTS: Readonly<Record<string, { readonly text: string; readonly shows: readonly string[] }>> = {
  compare: {
    text: fence(
      'compare title="Which hose?" winner=on',
      'options: Long, Short',
      'Reaches the shed: yes, no',
      'Weight: 3, 5',
    ),
    shows: ['Which hose?', 'Long', 'Reaches the shed'],
  },
  diff: {
    text: fence(
      'diff',
      '--- a/shed.ts',
      '+++ b/shed.ts',
      '@@ -1,2 +1,2 @@',
      ' const door = 1;',
      '-const hose = 1;',
      '+const hose = 2;',
    ),
    shows: ['shed.ts', 'const door = 1;'],
  },
  sequence: {
    text: fence(
      'sequence title="Water"',
      'actor ann "Ann"',
      'participant tap "Tap"',
      'ann -> tap: open',
      'tap --> ann: water',
    ),
    shows: ['Ann', 'Tap', 'open'],
  },
  stats: {
    text: fence('stats title="The week"', 'Litres "120" change=-6% [good] note="this week"'),
    shows: ['Litres', '120'],
  },
  timeline: {
    text: fence('timeline', '2026-03 The shed opens', '  With a new door', '2026-06 First roses [good]'),
    shows: ['The shed opens', 'With a new door', 'First roses'],
  },
};
/** What a person may have meant by the same word before it was a part, or a ferret may have written wrong. */
const CODE: Readonly<Record<string, readonly string[]>> = {
  compare: ['long  vs  short'],
  diff: ['- old hose', '+ new hose'],
  sequence: ['1, 2, 3'],
  stats: ['total = 12'],
  timeline: ['spring: roses'],
};

const draw = async (text: string) => {
  const mounted = await mount(
    inShell(
      <ReferenceSurfaceProvider surface={fixture().surface}>
        <HypermediaProse text={text} />
      </ReferenceSurfaceProvider>,
    ) as ReactNode as never,
  );
  await interact(() => Promise.resolve());
  return mounted;
};

describe('a part of a folder of its own', () => {
  it('has a row here for each that is drawn', () => {
    expect(Object.keys(PARTS).sort()).toEqual([...DRAWN_PART_WORDS].sort());
    expect(Object.keys(CODE).sort()).toEqual([...DRAWN_PART_WORDS].sort());
  });

  for (const [name, { text, shows }] of Object.entries(PARTS)) {
    it(`${name}: is drawn, and passes fy render check`, async () => {
      expect(typesOf(`Before.\n\n${text}\n\nAfter.`)).toEqual(['markdown', name, 'markdown']);
      expect(checkMessage(text)).toEqual([]);
      const { container, unmount } = await draw(text);
      const part = () => container.querySelector(`.dh-doc [data-dh-part="${name}"]`);
      // Its frame stands before its drawing is here.
      await settleUntil(() => (part()?.textContent ?? '') !== '', `the drawing of ${name}`, interact);
      for (const words of shows) expect(part()?.textContent).toContain(words);
      expect(container.querySelector('.code-block, .dh-error, [data-dh-missing], [data-lazy-piece-failed]')).toBeNull();
      await unmount();
    });

    it(`${name}: is the code it is where Durian cannot read it, and the same part beside it is drawn`, async () => {
      const body = CODE[name] ?? [];
      const message = ['**Before.**', fence(name, ...body), text, 'After.'].join('\n\n');
      expect(typesOf(message)).toEqual(['markdown', name, 'markdown']);
      const { container, unmount } = await draw(message);
      await settleUntil(() => container.querySelector(`[data-dh-part="${name}"]`) !== null, name, interact);
      const [block, ...rest] = [...container.querySelectorAll('.dh-doc .code-block')];
      expect(rest).toEqual([]);
      expect(block?.querySelector('.code-lang')?.textContent).toBe(name);
      expect(block?.querySelector('pre')?.textContent).toBe(body.join('\n'));
      expect(container.querySelector('.dh-error')).toBeNull();
      expect(container.querySelector('.dh-doc strong')?.textContent).toBe('Before.');
      await unmount();
    });
  }

  it('is read by the same rule inside tabs, rows and a :::human segment', () => {
    const good = PARTS.stats?.text ?? '';
    const bad = fence('stats', ...(CODE.stats ?? []));
    const text = [
      [':::tabs', '#### One', good, '#### Two', bad, ':::'].join('\n'),
      [':::accordion', '#### One', bad, ':::'].join('\n'),
      [':::human', good, bad, ':::'].join('\n'),
    ].join('\n\n');
    const read = JSON.stringify(mustRead(text, 'p-').doc.blocks);
    expect(read.match(/"type":"stats"/gu)).toHaveLength(2);
    expect(read.match(/"lang":"stats"/gu)).toHaveLength(3);
    expect(read).not.toContain('"type":"error"');
    expect(read).not.toContain('fy-as-code');
  });

  it('keeps an author’s text for another agent beside the drawing', async () => {
    const { container, unmount } = await draw([PARTS.stats?.text, '', ':::llm', 'Six percent less.', ':::'].join('\n'));
    expect(container.querySelector('details[data-fy-llm-only] pre')?.textContent).toBe('Six percent less.');
    await unmount();
  });

  it('that is over a cap of the format is code, and the rest of the text is drawn', () => {
    const rows = Array.from({ length: 400 }, (_, at) => `Bed ${at}: yes, no`);
    const text = ['Before.', fence('compare', 'options: Long, Short', ...rows), PARTS.timeline?.text].join('\n\n');
    expect(typesOf(text)).toEqual(['markdown', 'timeline']);
  });
});
