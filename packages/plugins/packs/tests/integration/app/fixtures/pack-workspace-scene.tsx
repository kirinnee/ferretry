/**
 * The browser entry for the Pack tab INSIDE THE REAL FERRET WORKSPACE (the shell's own `FerretWorkspace`: the chat row, the
 * resizable side column, its tab row with the Expand button, the phone's chips), over a FAKE client and invented data. Only the
 * chat is a stand-in (a long transcript and a composer with a draft, so what survives hiding it can be measured); the column, its
 * tabs, the panel slot and Pack's own panel and stylesheet are the ones that ship.
 *
 *   ?theme=<family>-<mode>   ?side=<column width in px>   ?pack=mockup|big
 *   window.__pack.open()     opens the column on the Pack tab (as the ferret's menu does, `requestSidePanel`)
 */
import { FerretWorkspace, requestSidePanel } from '@ferretry/app';
import { WithSlotPanels } from '@ferretry/app/testing/settings-shell';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import type { PacksClient } from '../../../../app/lib/client.ts';
import { createPanel } from '../../../../app/views/pack-panel.tsx';
import { bigPack, mockupEvents, mockupPack, PACK_NOW } from '../../../unit/support/pack-fixtures.ts';

Date.now = () => PACK_NOW;

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const side = params.get('side');
// The width the reader dragged the column to (`--fy-w-ferret-side`, applied on the root by the shell's own panel widths).
if (side !== null) document.documentElement.style.setProperty('--fy-w-ferret-side', `${side}px`);

const table = params.get('pack') === 'big' ? bigPack(60, 300) : mockupPack();
const client = {
  daemon: 'ws',
  call: async (route: string) => {
    if (route === 'GET /v1/ferrets/:ferretId/pack') return table;
    if (route === 'GET /v1/ferrets/:ferretId/pack/events') return mockupEvents();
    throw new Error(`no route ${route}`);
  },
} as unknown as PacksClient;
const Pack = createPanel(client) as unknown as ComponentType<PanelProps>;

const SUBJECT = 'f-mara';
(window as unknown as { __pack: { open: () => void } }).__pack = {
  open: () => requestSidePanel({ daemon: 'ws', ferret: SUBJECT, panelId: 'pack' }),
};

const LINES = Array.from(
  { length: 80 },
  (_, line) => `Fake line ${line + 1}: the conversation, invented for this picture.`,
);

/** A long transcript and a composer: the parts a hidden chat must keep (scroll place, draft). */
function Chat() {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-chat="">
      <div data-transcript="" style={{ flex: '1 1 0', minHeight: 0, overflowY: 'auto', padding: 16 }}>
        {LINES.map(text => (
          <p key={text} style={{ margin: '0 0 8px' }}>
            {text}
          </p>
        ))}
      </div>
      <div data-composer="" style={{ borderTop: '1px solid var(--border)', padding: 12 }}>
        <textarea
          aria-label="Message"
          data-draft=""
          rows={2}
          style={{ width: '100%', boxSizing: 'border-box', font: 'inherit' }}
        />
      </div>
    </div>
  );
}

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <WithSlotPanels
      slots={{ 'ferret.side': [{ plugin: 'packs', id: 'pack', view: props => <Pack {...(props as PanelProps)} /> }] }}
    >
      <div data-scene-ready="" style={{ display: 'flex', height: '100vh' }}>
        {window.innerWidth < 600 ? null : (
          <nav aria-label="Machine rail" style={{ flex: '0 0 64px', borderRight: '1px solid var(--border)' }} />
        )}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col" data-session={SUBJECT}>
          <FerretWorkspace chat={<Chat />} daemon="ws" subject={SUBJECT} />
        </main>
      </div>
    </WithSlotPanels>,
  );
