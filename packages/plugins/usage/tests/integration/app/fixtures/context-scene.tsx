/**
 * The browser entry for the Context view over INVENTED data and the REAL panel:
 *
 *   ?scene=pack | self | empty | partial | big     what the fake daemon answers (big: a pack of 340 ferrets, bounded)
 *   &theme=<family>-<mode>
 *   &pane=<px>                                     the width of the side pane the panel sits in (400, 720); absent: the page
 *   &shell=<px>|stacked                            the REAL ferret side column (`.fy-ferret-side`, the shell's own markup and
 *                                                  stylesheet) at that width, `stacked`: the column the narrow row puts under the chat,
 *                                                  the full width of a 700 px row
 */
import { createRoot } from 'react-dom/client';
import { ContextPanel } from '../../../../app/features/context/context-panel.tsx';
import type { UsageClient } from '../../../../app/shell.ts';
import { bigPackAnalysis, contextAnalysis, IDS } from '../../../unit/app/support/context-analysis.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'pack';
const NOW = Date.UTC(2026, 11, 20, 9, 0, 0) + 192 * 60_000;

const big = bigPackAnalysis();

const answer = (kind: string, scope: string) => {
  if (kind === 'big') return scope === 'self' ? contextAnalysis('self', { ferret: big.ferret }) : big;
  if (kind === 'empty')
    return contextAnalysis('self', {
      kpis: {
        ...contextAnalysis().kpis,
        ferrets: 1,
        calls: 0,
        turns: 0,
        tokensIn: 0,
        tokensInNew: 0,
        tokensOut: 0,
        cacheHitPercent: null,
        inPerTurn: null,
        peak: null,
        wallMs: null,
        cost: { usdMicros: 0, unpricedCalls: 0 },
      },
      growth: { window: null, series: [], omittedSeries: 0, misses: [] },
      compactions: [],
      turns: [],
      turnsTotal: 0,
      tools: [],
      inputSources: [],
    });
  if (kind === 'partial')
    return contextAnalysis(scope === 'self' ? 'self' : 'pack', {
      partial: {
        why: 'Stopped after 20 s; the next read continues from where this one stopped.',
        readFerrets: 2,
        ofFerrets: 3,
      },
    });
  return contextAnalysis(scope === 'self' ? 'self' : 'pack');
};

const client = {
  call: async (_route: string, init?: { query?: Record<string, string> }) =>
    answer(scene, init?.query?.scope ?? 'pack'),
} as unknown as UsageClient;

const shell = params.get('shell');
const panel = <ContextPanel client={client} subject={scene === 'big' ? big.ferret : IDS.mara} now={() => NOW} />;
const root = document.getElementById('root');
if (root !== null && shell !== null)
  // The markup `ferret-workspace.tsx` and `PanelSlot` draw around a `ferret.side` panel, so the shell's own rules (the column's
  // width and padding, the panel's scroll, the row's container query) act on the panel exactly as they do in the app.
  createRoot(root).render(
    <div
      className="fy-ferret-frame flex min-h-0 min-w-0"
      style={{
        height: 900,
        background: 'var(--bg)',
        // A window of 768+ whose row is under 720 (the open drawer takes the rest) stacks the column under the chat.
        ...(shell === 'stacked' ? { width: 700 } : { ['--fy-w-ferret-side' as string]: `${shell}px` }),
      }}
    >
      <div className="fy-ferret-row flex min-h-0 min-w-0 flex-1">
        <div className="min-w-0 flex-1" data-chat="" />
        <aside aria-label="Ferret side panel" className="fy-ferret-side" data-ferret-side="">
          <div className="fy-slot" data-slot="ferret.side">
            <div className="fy-panel" data-panel="usage.context" data-phone-shown="">
              {panel}
            </div>
          </div>
        </aside>
      </div>
    </div>,
  );
else if (root !== null)
  createRoot(root).render(
    <main
      style={{
        maxWidth: params.get('pane') === null ? 1_056 : Number(params.get('pane')),
        margin: params.get('pane') === null ? '0 auto' : '0',
        background: 'var(--bg)',
      }}
    >
      {panel}
    </main>,
  );
