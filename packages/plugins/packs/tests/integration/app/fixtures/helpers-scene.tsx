/** THROWAWAY (pictures only, never committed): the real helpers list with fake rows. ?state=none|finished|working &theme=<palette>-<mode> &style=<id> */
import { createRoot } from 'react-dom/client';
import type { PackRow } from '../../../../contract/index.ts';
import { HelpersPack } from '../../../../app/components/helpers.tsx';

const params = new URLSearchParams(window.location.search);
const root = document.documentElement;
root.dataset.theme = params.get('theme') ?? 'studio-light';
const style = params.get('style');
if (style !== null) root.dataset.style = style;
document.body.style.fontFamily = 'DejaVu Sans';

const row = (id: string, name: string, extra: Partial<PackRow>): PackRow => ({
  id,
  name,
  parent: 'lead',
  depth: 1,
  model: 'claude-sonnet-5-5',
  state: 'running',
  ferretState: 'working',
  ...extra,
});
const WORKING = [
  row('k1', 'nadia', {}),
  row('k2', 'tomi', { state: 'needs-you', ferretState: 'idle', model: 'claude-opus-5-5', last: { at: '2026-12-20T12:00:00.000Z' as never, source: 'message', text: 'Which branch?' } }),
  row('k3', 'ines', { state: 'waiting', ferretState: 'idle', model: 'gpt-6.2-sol' }),
];
const FINISHED = [row('k4', 'odo', { state: 'ended', ferretState: 'stopped' }), row('k5', 'wren', { state: 'ended', ferretState: 'stopped' })];
const state = params.get('state') ?? 'none';
const rows = state === 'working' ? [...WORKING, ...FINISHED] : state === 'finished' ? FINISHED : [];
const mount = document.getElementById('root');
if (mount !== null)
  createRoot(mount).render(
    <div style={{ padding: 16 }}>
      <section data-panel="helpers" style={{ maxWidth: 420, minHeight: 280, border: '1px solid var(--border)', borderRadius: 12, padding: 16, background: 'var(--surface)' }}>
        <HelpersPack rows={rows} onOpenFerret={() => undefined} hrefOf={id => `/d/laptop/ferrets/${id}/chat`} />
      </section>
    </div>,
  );
