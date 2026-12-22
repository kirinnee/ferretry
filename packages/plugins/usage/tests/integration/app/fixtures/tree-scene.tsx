/**
 * The browser entry for the Command tree over INVENTED data and the REAL Time panel (Calls tab):
 *
 *   ?scene=full | more | empty | off      what the fake daemon answers (more: a long tail of stacks under 1%)
 *   &look=<style>-<palette>-<mode>        studio-default-light, paint-watercolour-dark ... (default studio-default-light)
 */
import { createRoot } from 'react-dom/client';
import { TimePanel } from '../../../../app/features/time/time-panel.tsx';
import { fakeClient } from '../../../unit/app/support/client.ts';
import { FERRET, timeAnalysis } from '../../../unit/app/support/time-analysis.ts';
import { TREE, timeCalls } from '../../../unit/app/support/time-calls.ts';

const params = new URLSearchParams(window.location.search);
const [style = 'studio', palette = 'default', mode = 'light'] = (params.get('look') ?? 'studio-default-light').split(
  '-',
);
const root = document.documentElement;
root.dataset.style = style;
root.dataset.palette = palette;
root.dataset.mode = mode;
root.dataset.theme = palette === 'default' ? `${style}-${mode}` : `${palette}-${mode}`;
const scene = params.get('scene') ?? 'full';

const tiny = (word: 'rg' | 'fd' | 'jq' | 'sed', seenMs: number) => ({
  words: ['direnv', 'bash', word] as const,
  cpuMs: 40,
  seenMs,
  selfMs: seenMs,
  peakBytes: 5_000_000,
  runs: 2,
});
const tree = (() => {
  if (scene === 'empty') return { groups: [], unmeasured: 0, leftOut: 0, noEnd: 0 };
  if (scene !== 'more') return TREE;
  const [first, ...rest] = TREE.groups;
  return {
    ...TREE,
    groups: [
      first && {
        ...first,
        alone: [
          ...first.alone,
          { word: 'rg', ms: 20_000 },
          { word: 'fd', ms: 15_000 },
          { word: 'jq', ms: 9_000 },
          { word: 'sed', ms: 6_000 },
        ],
        nodes: [...first.nodes, tiny('rg', 20_000), tiny('fd', 15_000), tiny('jq', 9_000), tiny('sed', 6_000)],
      },
      ...rest,
    ].filter(Boolean),
  };
})();

const client = fakeClient({
  'GET /v1/ferrets/:ferretId/time': () => timeAnalysis({ computedAt: new Date().toISOString() as never }),
  'GET /v1/ferrets/:ferretId/time/calls': () =>
    timeCalls({
      live: true,
      tree: tree as never,
      ...(scene === 'off' ? { meter: { state: 'off', why: 'none here' } } : {}),
    } as never),
});
const el = document.getElementById('root');
if (el !== null)
  createRoot(el).render(
    <main style={{ maxWidth: 1_056, margin: '0 auto', background: 'var(--bg)' }}>
      <TimePanel client={client} subject={FERRET} />
    </main>,
  );
