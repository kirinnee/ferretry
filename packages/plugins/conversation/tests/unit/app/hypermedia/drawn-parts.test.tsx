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

/** What stands in the place of a file here: the page of these tests has no reader for one (`use-media.test.tsx` has). */
const NO_READER = "this page cannot read a ferret's files";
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
  calendar: {
    text: fence(
      'calendar title="The week" date=2026-11-23 view=week',
      '2026-11-24 10:00-11:30 Plant the roses',
      '2026-11-25 all day Rest',
    ),
    shows: ['The week', 'Plant the roses'],
  },
  fishbone: {
    text: fence(
      'fishbone title="Why is it dry?"',
      'effect: The bed is dry',
      'Water: the tap is closed',
      '  since Monday',
      'People: nobody looked',
    ),
    shows: ['The bed is dry', 'the tap is closed'],
  },
  flame: {
    text: fence('flame unit=ms', '0 120 water', '  2 14 open.tap', '  15 95 fill.can'),
    shows: ['water', 'fill.can'],
  },
  gantt: {
    text: fence(
      'gantt title="The bed"',
      'section Work',
      'dig "Dig" 2026-12-01 .. 2026-12-04 done',
      'plant "Plant" after dig 3d',
    ),
    shows: ['The bed', 'Dig', 'Plant'],
  },
  graph: {
    text: fence('graph title="Who waters what"', 'node tap "The tap"', 'node bed "The bed"', 'tap -> bed'),
    shows: ['The tap', 'The bed'],
  },
  http: {
    text: fence(
      'http title="Ask"',
      'GET /beds?wet=yes HTTP/1.1',
      'Host: garden.example.com',
      '',
      'HTTP/1.1 200 OK',
      'Content-Type: application/json',
      '',
      '{ "beds": 3 }',
    ),
    shows: ['/beds', 'garden.example.com', '200'],
  },
  log: {
    text: fence('log title="The tap"', '2026-11-20T10:08:01Z info  tap opened', '2026-11-20T10:09:03Z warn  water low'),
    shows: ['tap opened', 'water low'],
  },
  math: { text: fence('math', '\\frac{1}{3} + x^2'), shows: ['x', '1', '3'] },
  sankey: {
    text: fence('sankey title="Where it goes" unit=l', 'tank -> roses: 12', 'tank -> herbs: 4'),
    shows: ['roses', 'herbs'],
  },
  stacktrace: {
    text: fence(
      'stacktrace lang=js',
      'TypeError: no water',
      '    at open (/shed/tap.js:3:7)',
      '    at main (/shed/main.js:9:1)',
    ),
    shows: ['no water', 'tap.js'],
  },
  trace: {
    text: fence('trace unit=ms', 'garden water 0 100 id=root', '  tap open 10 80 id=tap'),
    shows: ['garden', 'open'],
  },
  venn: {
    text: fence('venn title="Who waters"', 'set ann "Ann"', 'set ben "Ben"', 'ann: Roses', 'ann & ben: Herbs'),
    shows: ['Ann', 'Roses', 'Herbs'],
  },
  wardley: {
    text: fence(
      'wardley title="The garden"',
      'anchor eater "Eater" visible=0.95 evolution=0.6',
      'component bean "Bean" visible=0.6 evolution=0.8',
      'eater -> bean',
    ),
    shows: ['Eater', 'Bean'],
  },
  weather: {
    text: fence(
      'weather place="The garden" unit=c',
      '2026-11-22 sun 18/11 rain=0% wind=12km/h',
      '2026-11-24 rain 14/9 rain=80% wind=30km/h',
    ),
    shows: ['The garden', '18'],
  },
  audio: {
    text: fence(
      'audio src="media:tap.mp3" title="The tap" duration=0:12 transcript=open',
      '0:00 Ana: Listen.',
      '0:04 Ben: Water.',
    ),
    shows: ['The tap', 'Listen.'],
  },
  'chart-kinds': {
    text: fence(
      'chart',
      'kind: histogram',
      'title: How long the tap runs',
      'x: { label: minutes }',
      'y: { label: days }',
      'bins: 4',
      'data: [1, 2, 2, 3, 3, 3, 4, 5, 7]',
    ),
    shows: ['How long the tap runs', 'minutes'],
  },
  'compare-image': {
    text: fence(
      'compare-image title="The bed" before="Dry" after="Wet"',
      'before: media:dry.png "A dry bed"',
      'after: media:wet.png "A wet bed"',
    ),
    // Its pictures are asked for when it is near the screen, which nothing here is.
    shows: ['Loading'],
  },
  downloads: {
    text: fence('downloads title="Files"', 'https://example.com/plan.pdf "The plan" 2.4 MB'),
    shows: ['The plan', '2.4 MB'],
  },
  explore: {
    text: fence('json explore title="One bed"', '{ "bed": "north", "litres": 12 }'),
    shows: ['north', 'litres'],
  },
  gallery: {
    text: fence(
      'gallery title="The beds" view=grid',
      '![The north bed](media:north.png "North")',
      '![The south bed](media:south.png)',
    ),
    shows: ['The beds'],
  },
  glossary: {
    text: fence('glossary title="Words"', 'term tap "the tap": where the water comes from'),
    shows: ['Words', 'where the water comes from'],
  },
  lottie: { text: fence('lottie src="media:drip.json" title="Drip"', 'alt: A drop falls.'), shows: ['Drip'] },
  map: {
    text: fence(
      'map title="To the garden"',
      'place shed "Shed" 51.507, -0.128',
      'place bed "Bed" 51.511, -0.117',
      'route path "Path" by=walk: shed -> bed',
    ),
    shows: ['Shed', 'Bed'],
  },
  pdf: { text: fence('pdf src="media:plan.pdf" title="The plan"'), shows: [NO_READER] },
  video: { text: fence('video src="media:rain.mp4" title="Rain" duration=0:12'), shows: ['0:12'] },
};
/** What a person may have meant by the same word before it was a part, or a ferret may have written wrong. */
const CODE: Readonly<Record<string, readonly string[]>> = {
  compare: ['long  vs  short'],
  diff: ['- old hose', '+ new hose'],
  sequence: ['1, 2, 3'],
  stats: ['total = 12'],
  timeline: ['spring: roses'],
  calendar: ['today: nothing'],
  fishbone: ['a bone'],
  flame: ['it burns'],
  gantt: ['first dig, then plant'],
  graph: ['a graph of <things>'],
  http: ['get the beds'],
  log: ['@highlight nothing at all'],
  math: ['\\frac{1}{'],
  sankey: ['tank to roses'],
  stacktrace: ['it broke'],
  trace: ['no numbers here'],
  venn: ['ann and ben'],
  wardley: ['a map of beans'],
  weather: ['wet and cold'],
  audio: ['a sound'],
  'chart-kinds': ['a box of plots'],
  'compare-image': ['before and after'],
  downloads: ['two files'],
  explore: ['{ no json'],
  gallery: ['four pictures'],
  glossary: ['words we use'],
  lottie: ['it moves'],
  map: ['from the shed to the bed'],
  pdf: ['the plan'],
  video: ['a film'],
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
  it('has words here only of parts there are (the sample of every part is drawn in `new-parts.test.ts`)', () => {
    expect(Object.keys(PARTS).filter(name => !DRAWN_PART_WORDS.has(name))).toEqual([]);
    expect(Object.keys(CODE).sort()).toEqual(Object.keys(PARTS).sort());
  });

  for (const [name, { text, shows }] of Object.entries(PARTS)) {
    it(`${name}: is drawn, and passes fy render check`, async () => {
      expect(typesOf(`Before.\n\n${text}\n\nAfter.`)).toEqual(['markdown', name, 'markdown']);
      // A list of words may say that a word of it stands nowhere in the text, which is no mistake.
      expect(checkMessage(text).filter(({ level }) => level === 'error')).toEqual([]);
      const { container, unmount } = await draw(text);
      const part = () => container.querySelector(`.dh-doc [data-dh-part="${name}"]`);
      // Its frame stands before its drawing is here, and a file is asked for after that.
      await settleUntil(
        () => shows.every(words => part()?.textContent?.includes(words) === true),
        `the drawing of ${name}`,
        interact,
      );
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
