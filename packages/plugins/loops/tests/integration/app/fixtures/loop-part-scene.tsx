/** The browser entry for the Loop part: the REAL `LoopPart` over invented data on a fixed clock. `?theme=<family>-<mode>`. */
import { createRoot } from 'react-dom/client';
import { LoopPart } from '../../../../app/views/loop-part.tsx';
import type { LoopRead, LoopSeatRead } from '../../../../contract/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
// The app's shell is the viewport: `html, body { height: 100%; overflow: hidden }`. A full-page picture of a scene taller than the
// window would then end where the window ends, which made the card look cut off after round 2. The card itself never clipped.
for (const element of [document.documentElement, document.body]) {
  element.style.height = 'auto';
  element.style.overflow = 'visible';
}

const MIN = 60_000;
const T0 = Date.parse('2026-02-03T09:00:00Z');
const NOW = T0 + 190 * MIN;
const seat = (over: Partial<LoopSeatRead> & Pick<LoopSeatRead, 'role' | 'ferret' | 'from' | 'to'>): LoopSeatRead => ({
  area: null,
  model: 'made-up-model-a',
  waiting: null,
  tokens: { input: 480_000, cached: 410_000, output: 21_300 },
  usdMicros: 1_840_000,
  context: { tokens: 96_000, window: 200_000 },
  partial: false,
  ...over,
});
const at = (minute: number) => T0 + minute * MIN;

const READ: LoopRead = {
  task: 'F7',
  run: { state: 'active', reason: null, of: 6 },
  rounds: [
    {
      n: 1,
      state: 'closed',
      head: 'a'.repeat(40),
      decided: ['Weighed: 2 must be fixed, 1 small note, 1 merged.'],
      seats: [
        seat({ role: 'builder', ferret: 'f-b1', from: at(0), to: at(38) }),
        seat({
          role: 'reviewer',
          area: 'area 1',
          ferret: 'f-r1a',
          model: 'made-up-model-b',
          from: at(40),
          to: at(52),
          usdMicros: 620_000,
        }),
        seat({
          role: 'reviewer',
          area: 'area 1',
          ferret: 'f-r1b',
          model: 'made-up-model-c',
          from: at(40),
          to: at(55),
          usdMicros: 410_000,
          context: { tokens: 61_000, window: 200_000 },
        }),
        seat({
          role: 'dampener',
          ferret: 'f-d1',
          from: at(56),
          to: at(61),
          usdMicros: 300_000,
          context: { tokens: 38_000, window: 200_000 },
        }),
      ],
    },
    {
      n: 2,
      state: 'closed',
      head: 'b'.repeat(40),
      decided: [
        'The builder was sent back 1 time for red checks.',
        'Weighed: 1 must be fixed, 2 small notes, 0 merged.',
      ],
      seats: [
        seat({
          role: 'builder',
          ferret: 'f-b2',
          from: at(63),
          to: at(121),
          usdMicros: 2_950_000,
          context: { tokens: 142_000, window: 200_000 },
        }),
        // One value nobody knows: Usage has not read this ferret yet.
        seat({
          role: 'reviewer',
          area: 'area 1',
          ferret: 'f-r2a',
          model: 'made-up-model-b',
          from: at(123),
          to: at(140),
          tokens: null,
          usdMicros: null,
          context: null,
        }),
        seat({
          role: 'reviewer',
          area: 'area 1',
          ferret: 'f-r2b',
          model: 'made-up-model-c',
          from: at(123),
          to: at(146),
          usdMicros: 505_000,
        }),
        seat({ role: 'dampener', ferret: 'f-d2', from: at(147), to: at(152), usdMicros: 280_000 }),
      ],
    },
    {
      n: 3,
      state: 'reviewing',
      head: 'c'.repeat(40),
      decided: [],
      seats: [
        seat({ role: 'builder', ferret: 'f-b3', from: at(154), to: at(182), usdMicros: 1_400_000 }),
        seat({
          role: 'reviewer',
          area: 'area 1',
          ferret: 'f-r3a',
          model: 'made-up-model-b',
          from: at(184),
          to: null,
          usdMicros: 150_000,
          tokens: { input: 90_000, cached: 70_000, output: 4_000 },
          context: { tokens: 44_000, window: 200_000 },
        }),
        // Standing in the start line: it waits for a free place and has used no minutes.
        seat({
          role: 'reviewer',
          area: 'area 1',
          ferret: 'f-r3b',
          model: 'made-up-model-c',
          from: at(184),
          to: null,
          waiting: 'a free place',
          tokens: null,
          usdMicros: null,
          context: null,
        }),
      ],
    },
  ],
  notes: ['Rename the helper so its name says what it returns.', 'The empty case has no test of its own.'],
};

createRoot(document.getElementById('root') ?? document.body.appendChild(document.createElement('div'))).render(
  <div data-scene-ready="" style={{ padding: 16, maxWidth: 880 }}>
    <section className="kt-panel" style={{ padding: 12 }}>
      <LoopPart now={NOW} read={READ} />
    </section>
  </div>,
);
