/**
 * The browser entry for the Time page's Sankey over INVENTED data (made-up names, never a real machine's), mounted as the page mounts it:
 * a closed section inside a fold page, with its own Filter button and the page's one filter state.
 *
 *   ?theme=<palette>-<mode>            or ?look=<style>-<palette>-<mode> (the Paint style with Watercolour colours: paint-watercolour-light)
 *   &scene=pack | one | stress         six ferrets, one ferret, or forty ferrets with long names and thirty programs
 */
import { FoldPage } from '@ferretry/app/ui';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { TimeBreakdownRow } from '../../../contract/index.ts';
import { type Filters, startFilters } from '../../../app/features/time/flame-model.ts';
import { SankeySection } from '../../../app/features/time/sankey-section.tsx';
import type { SankeyInput } from '../../../app/features/time/sankey-model.ts';

const params = new URLSearchParams(window.location.search);
const root = document.documentElement;
const look = params.get('look');
if (look !== null) {
  const [style, palette, mode] = look.split('-');
  root.dataset.style = style ?? 'paint';
  root.dataset.palette = palette ?? 'watercolour';
  root.dataset.mode = mode ?? 'light';
  root.dataset.theme = `${palette ?? 'watercolour'}-${mode ?? 'light'}`;
} else root.dataset.theme = params.get('theme') ?? 'studio-light';

const MIN = 60_000;
const row = (extra: Partial<TimeBreakdownRow> & Pick<TimeBreakdownRow, 'kind'>, minutes: number): TimeBreakdownRow => ({
  waiting: false,
  count: Math.max(1, Math.round(minutes / 2)),
  ...extra,
  ms: Math.round(minutes * MIN),
});

/** One ferret's day, scaled: the same shape for every ferret, so the flows line up. */
const day = (scale: number, programs: readonly string[] = []): TimeBreakdownRow[] => [
  row({ kind: 'ci', waiting: true, command: 'ci', target: 'gh' }, 42 * scale),
  row({ kind: 'model' }, 30 * scale),
  row({ kind: 'build', command: 'test', target: 'bun' }, 14 * scale),
  row({ kind: 'build', command: 'test', target: 'bun', waiting: true }, 3 * scale),
  row({ kind: 'build', command: 'typecheck', target: 'tsc' }, 6 * scale),
  row({ kind: 'build', command: 'lint', target: 'biome' }, 2 * scale),
  row({ kind: 'sleep', waiting: true, command: 'sleep', target: 'sleep' }, 8 * scale),
  row({ kind: 'command', tool: 'Read' }, 3 * scale),
  row({ kind: 'command', tool: 'Edit' }, 4 * scale),
  row({ kind: 'command', tool: 'Bash', command: 'git', target: 'git' }, 5 * scale),
  row({ kind: 'you', waiting: true }, 6 * scale),
  row({ kind: 'ferret', waiting: true, command: 'ferret', target: 'fy' }, 5 * scale),
  row({ kind: 'idle', waiting: true }, 700 * scale),
  row({ kind: 'none' }, 60 * scale),
  ...programs.map((program, index) => row({ kind: 'command', tool: 'Bash', target: program }, 0.5 + (index % 7) * 0.4)),
];

const NAMES = ['milo', 'nora', 'tess', 'otto', 'pax', 'juno'];
const SCALES = [2.2, 1.3, 0.55, 0.3, 0.12, 0.05];

const inputs = (scene: string | null): readonly SankeyInput[] => {
  if (scene === 'one') return [{ ferret: undefined, name: 'This ferret', rows: day(1) }];
  if (scene === 'stress') {
    const programs = Array.from({ length: 30 }, (_, n) => `a-rather-long-program-name-${String(n).padStart(2, '0')}`);
    return Array.from({ length: 40 }, (_, n) => ({
      ferret: `f${String(n)}`,
      name: `ferret-with-a-very-long-made-up-name-${String(n).padStart(2, '0')}`,
      rows: day(2.4 / (1 + n * 0.35), programs),
    }));
  }
  return NAMES.map((name, n) => ({ ferret: name, name, rows: day(SCALES[n] ?? 0.1) }));
};

const data = inputs(params.get('scene'));
const pack = data.length > 1;

function Scene() {
  const [left, setLeft] = useState<Filters>(startFilters);
  return (
    <FoldPage page="usage-sankey-scene">
      <SankeySection
        id="sankey"
        inputs={data}
        left={left}
        onLeft={setLeft}
        scope={
          pack
            ? 'Covers the whole time, not the part you zoomed to. Ferrets run side by side, so this is ferret time, longer than the clock.'
            : 'Covers the whole time, not the part you zoomed to.'
        }
        summary={pack ? `${String(data.length)} ferrets, side by side` : 'Tests 10%, Waiting for CI 40%'}
        title={pack ? "Where the pack's time flows" : 'Where the time flows'}
      />
    </FoldPage>
  );
}

const element = document.getElementById('root');
if (element !== null)
  createRoot(element).render(
    <main style={{ maxWidth: 1_056, margin: '0 auto', padding: '8px 0', background: 'var(--bg)' }}>
      <Scene />
    </main>,
  );
