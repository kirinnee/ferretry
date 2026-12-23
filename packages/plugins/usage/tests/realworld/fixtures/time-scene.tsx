/**
 * The browser entry for the Time page over INVENTED data and the REAL panel (made-up ferret, never a real machine's):
 *
 *   ?theme=<palette>-<mode>            or ?look=<style>-<palette>-<mode> (the Paint style with Watercolour colours: paint-watercolour-light)
 *   &pane=<px>                         the width of the pane the panel sits in
 *   &scene=rich | small                the busy ferret, or the small one the unit tests use
 */
import { createRoot } from 'react-dom/client';
import { TimePanel } from '../../../app/features/time/time-panel.tsx';
import type { UsageClient } from '../../../app/shell.ts';
import { richAnalysis, richPack } from '../../unit/app/support/time-rich.ts';
import { FERRET, timeAnalysis } from '../../unit/app/support/time-analysis.ts';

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

const rich = richAnalysis();
const small = timeAnalysis();
const pack = richPack();

const client = {
  call: async (route: string, init?: { query?: Record<string, string> }) => {
    const sum = init?.query?.breakdown === '1';
    if (route.endsWith('/time/pack'))
      return sum ? pack : { ...pack, lanes: pack.lanes.map(({ breakdown: _drop, ...lane }) => lane) };
    const answer = params.get('scene') === 'small' ? small : rich;
    const { breakdown: _drop, ...without } = { ...answer, helpers: 5 };
    return sum ? { ...answer, helpers: 5 } : without;
  },
} as unknown as UsageClient;

const element = document.getElementById('root');
if (element !== null)
  createRoot(element).render(
    <main
      style={{
        maxWidth: params.get('pane') === null ? 1_056 : Number(params.get('pane')),
        margin: params.get('pane') === null ? '0 auto' : '0',
        background: 'var(--bg)',
      }}
    >
      <TimePanel client={client} subject={FERRET} />
    </main>,
  );
