/**
 * The browser entry for the MCP Registry row: the REAL row over a scripted client, fake data only.
 *
 *   ?style=<style>&palette=<palette>&mode=light|dark
 *   ?case=off | reading | on | failed
 */
import { createRoot } from 'react-dom/client';
import type { McpRegistryStatus } from '../../../../contract/index.ts';
import { McpRegistryRow } from '../../../../app/views/mcp-registry-row.tsx';

const params = new URLSearchParams(window.location.search);
const html = document.documentElement;
html.dataset.style = params.get('style') ?? 'studio';
html.dataset.palette = params.get('palette') ?? 'studio';
html.dataset.mode = params.get('mode') ?? 'light';
html.dataset.theme = `${html.dataset.palette}-${html.dataset.mode}`;

const CASES: Record<string, McpRegistryStatus> = {
  off: { added: false, state: 'off', rows: 0 },
  reading: { added: true, state: 'reading', rows: 41_300 },
  on: { added: true, state: 'on', rows: 97_961, readAt: '2026-12-20T09:00:00.000Z' },
  failed: { added: true, state: 'failed', rows: 41_300, note: 'The MCP Registry could not be reached.' },
};

const status = CASES[params.get('case') ?? 'off'] ?? CASES.off;
const client = { call: async <Answer,>(): Promise<Answer> => status as Answer };

// The row as the page holds it: the same column the "Add a registry" block sits in.
createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="mx-auto flex w-full max-w-[640px] min-w-0 flex-col gap-xs p-3">
    <McpRegistryRow client={client} />
  </div>,
);
