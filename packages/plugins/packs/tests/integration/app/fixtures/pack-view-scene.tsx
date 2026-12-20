/**
 * The browser entry for the Pack view over a FAKE client (no daemon, no real data): the real panel and the stylesheet that
 * ships. Every figure and name is invented (`tests/unit/support/pack-fixtures.ts`).
 *
 *   ?theme=<family>-<mode>   ?style=<style pack>   ?mode=light|dark   ?pack=mockup|reading|big|empty|crowded   ?w=<panel width in px>
 *
 * `mockup` is the five-ferret pack, every one priced (the ones at work with their cost so far); `reading` is the pack while Usage
 * is still reading it: a pending, a partial, an unreadable and a floor, each with its sentence.
 */
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import type { PacksClient } from '../../../../app/lib/client.ts';
import { createPanel } from '../../../../app/views/pack-panel.tsx';
import {
  bigPack,
  crowdedPack,
  mockupEvents,
  mockupPack,
  PACK_NOW,
  pricedMockupPack,
} from '../../../unit/support/pack-fixtures.ts';

// A fixed clock, so "1m" and "2h 11m" read the same on every run and every machine.
Date.now = () => PACK_NOW;

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
// The style pack and the colour mode the shell sets on the root: a style may add a bevel or a border to a control, never shrink it.
const style = params.get('style');
if (style !== null) document.documentElement.dataset.style = style;
const mode = params.get('mode');
if (mode !== null) document.documentElement.dataset.mode = mode;
const which = params.get('pack') ?? 'mockup';
const width = params.get('w');

const table =
  which === 'crowded'
    ? crowdedPack()
    : which === 'big'
      ? bigPack(60, 300)
      : which === 'empty'
        ? { ...mockupPack(), rows: [] }
        : which === 'priced'
          ? pricedMockupPack()
          : mockupPack();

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
