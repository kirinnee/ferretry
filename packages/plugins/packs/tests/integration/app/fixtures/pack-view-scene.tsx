/**
 * The browser entry for the Pack view over a FAKE client (no daemon, no real data): the real panel and the stylesheet that
 * ships. Every figure and name is invented (`tests/unit/support/pack-fixtures.ts`).
 *
 *   ?theme=<family>-<mode>   ?pack=mockup|big|empty   ?w=<panel width in px>
 */
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import type { PacksClient } from '../../../../app/lib/client.ts';
import { createPanel } from '../../../../app/views/pack-panel.tsx';
import { bigPack, mockupEvents, mockupPack, PACK_NOW } from '../../../unit/support/pack-fixtures.ts';

// A fixed clock, so "1m" and "2h 11m" read the same on every run and every machine.
Date.now = () => PACK_NOW;

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const which = params.get('pack') ?? 'mockup';
const width = params.get('w');

const table = which === 'big' ? bigPack(60, 300) : which === 'empty' ? { ...mockupPack(), rows: [] } : mockupPack();

const client = {
  call: async (route: string) => {
    if (route === 'GET /v1/ferrets/:ferretId/pack') return table;
    if (route === 'GET /v1/ferrets/:ferretId/pack/events') return mockupEvents();
    throw new Error(`no route ${route}`);
  },
} as unknown as PacksClient;

const Panel = createPanel(client) as unknown as ComponentType<PanelProps>;
const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
createRoot(root).render(
  <div data-scene-ready="" style={{ width: width === null ? '100%' : `${width}px` }}>
    <Panel subject="f-mara" />
  </div>,
);
