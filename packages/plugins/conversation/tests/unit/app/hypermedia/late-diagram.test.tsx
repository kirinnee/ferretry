/**
 * DURIAN'S STATE, CLASS AND ER DIAGRAMS, drawn: each from its own small language to the picture on the page. One that cannot be read, or cannot
 * be laid out, is the code it is, and the text around it stays.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount, settleUntil } from '@ferretry/app/testing';
import type { DiagramBlock } from 'durian-markdown';
import type { ReactNode } from 'react';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import LateDiagram from '../../../../app/hypermedia/late-diagram.tsx';
import { checkMessage } from '../../../../cli/reading/check.ts';
import { DIAGRAM_WORDS } from '../../../../contract/durian-fences.ts';
import { mustRead } from './must-read.ts';
import { drawAtOnce } from './near-screen.ts';
import { fixture, inShell } from './surface-fixture.tsx';

drawAtOnce();

const FENCE = '`'.repeat(3);
const fence = (info: string, ...body: readonly string[]): string => [`${FENCE}${info}`, ...body, FENCE].join('\n');
const typesOf = (text: string): readonly string[] => mustRead(text, 'p-').doc.blocks.map(block => block.type);

const GOOD: Readonly<Record<string, { readonly text: string; readonly shows: readonly string[] }>> = {
  state: {
    text: fence('state title="The tap"', '[start] -> shut', 'shut -> open "turn"', 'open -> shut "turn back"'),
    shows: ['The tap', 'shut', 'open'],
  },
  class: {
    text: fence('class title="The shed"', 'class Bed', '  + id: BedId', 'class Tap', 'Tap -> 1 Bed "waters"'),
    shows: ['The shed', 'Bed', 'Tap'],
  },
  er: {
    text: fence(
      'er title="Who waters"',
      'entity person "Person"',
      '  id uuid pk',
      'entity bed "Bed"',
      '  id uuid pk',
      '  person_id uuid fk -> person.id',
      'person 1 -- 0..* bed "waters"',
    ),
    shows: ['Who waters', 'Person', 'Bed', 'person_id'],
  },
};
const CODE: Readonly<Record<string, readonly string[]>> = {
  state: ['the tap is shut'],
  class: ['Bed { id = 1 }'],
  er: ['a person waters a bed'],
};

const show = async (node: ReactNode) => {
  const mounted = await mount(
    inShell(<ReferenceSurfaceProvider surface={fixture().surface}>{node}</ReferenceSurfaceProvider>) as never,
  );
  await interact(() => Promise.resolve());
  return mounted;
};

describe('a state, class or ER diagram', () => {
  it('has a row here for each', () => {
    expect(Object.keys(GOOD).sort()).toEqual([...DIAGRAM_WORDS].sort());
    expect(Object.keys(CODE).sort()).toEqual([...DIAGRAM_WORDS].sort());
  });

  for (const [name, { text, shows }] of Object.entries(GOOD)) {
    it(`${name}: is drawn with its words, offers no 3D view, and passes fy render check`, async () => {
      expect(typesOf(`Before.\n\n${text}\n\nAfter.`)).toEqual(['markdown', name, 'markdown']);
      expect(checkMessage(text)).toEqual([]);
      const { container, unmount } = await show(<HypermediaProse text={text} />);
      const part = () => container.querySelector(`.dh-doc [data-dh-part="${name}"]`);
      await settleUntil(() => part()?.querySelector('svg') != null, name, interact);
      for (const words of shows) expect(part()?.textContent).toContain(words);
      expect(container.querySelector('.code-block, .cw-error, .scn-mode, [data-lazy-piece-failed]')).toBeNull();
      await unmount();
    });

    it(`${name}: is the code it is where Durian cannot read it, and the text around it stays`, async () => {
      const body = CODE[name] ?? [];
      const message = ['**Before.**', fence(name, ...body), text].join('\n\n');
      expect(typesOf(message)).toEqual(['markdown', name]);
      const { container, unmount } = await show(<HypermediaProse text={message} />);
      const [block, ...rest] = [...container.querySelectorAll('.dh-doc .code-block')];
      expect(rest).toEqual([]);
      expect(block?.querySelector('.code-lang')?.textContent).toBe(name);
      expect(block?.querySelector('pre')?.textContent).toBe(body.join('\n'));
      await unmount();
    });
  }

  it('is another drawing when its source is another one', async () => {
    const read = (text: string) => mustRead(text, 'p-').doc.blocks[0] as DiagramBlock;
    const second = fence('state title="The door"', '[start] -> locked', 'locked -> free "key"');
    const view = await show(<LateDiagram block={read(GOOD.state?.text ?? '')} />);
    await settleUntil(() => view.container.textContent?.includes('shut') === true, 'the first', interact);
    await view.render(inShell(<LateDiagram block={read(second)} />) as never);
    await settleUntil(() => view.container.textContent?.includes('locked') === true, 'the second', interact);
    expect(view.container.textContent).not.toContain('shut');
    await view.unmount();
  });
});

describe('a diagram only the page finds wrong', () => {
  // The builds' worker reads the language and lays nothing out: what the engine says is heard here (`durian-shims/diagram-scene.ts`).
  let answer: () => { readonly errors: readonly unknown[] } = () => ({ errors: [] });
  mock.module('durian-markdown/scene', () => ({ compileScene: () => answer() }));
  afterEach(() => {
    answer = () => ({ errors: [] });
  });

  for (const [why, say] of [
    ['has a mistake', () => ({ errors: [{ line: 1, msg: 'no room' }] })],
    [
      'takes more work than one drawing may',
      () => {
        throw new Error('over its budget');
      },
    ],
  ] as const)
    it(`is the code it is when it ${why}`, async () => {
      answer = say;
      const { container, unmount } = await show(<HypermediaProse text={GOOD.state?.text ?? ''} />);
      await settleUntil(() => container.querySelector('.code-block') !== null, 'the code', interact);
      expect(container.querySelector('.code-block pre')?.textContent).toContain('shut -> open "turn"');
      expect(container.querySelector('.scn, .cw-error')).toBeNull();
      await unmount();
    });
});
