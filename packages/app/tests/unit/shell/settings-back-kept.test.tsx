import { describe, expect, test } from 'bun:test';
import { generated } from '../../../src/generated/surfaces.ts';
import { MACHINE_AWAY_MS } from '../../../src/shell/settings-offline-line.tsx';
import { interact } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, pass } from './frame-fixtures.tsx';

/**
 * WHAT SOMEBODY TYPED IS NEVER LOST BY THE REMOUNT, and a saved ferret list still wins over the offline sentence.
 */

const MACHINE = 'ws';

const notes = manifestOf('notes', {
  ui: { settings: [{ id: 'field', label: 'Notes field', order: 10, group: 'behaviour' }] },
});
const notesEntry = entryOf(notes, {
  screens: {},
  settings: { field: () => <input data-testid="note" defaultValue="" /> },
} as never);

describe('typed text is never lost by the remount', () => {
  test('a field typed into while the machine was away is the same field, with its text, when the machine is back', async () => {
    const app = await bootApp({ surfaces: [notesEntry], machines: [MACHINE], path: `/d/${MACHINE}/settings/notes/field` });
    try {
      await pass(MACHINE_AWAY_MS + 500);
      console.log("DIAG", (app.view.container.textContent ?? "").slice(-500), "|", app.view.container.querySelector(".fy-settings-page")?.outerHTML.slice(0, 600));
      const field = app.view.container.querySelector<HTMLInputElement>('[data-testid="note"]');
      expect(field).not.toBeNull();
      await interact(() => {
        if (field === null) return;
        field.value = 'a made-up note';
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(800);
      const now = app.view.container.querySelector<HTMLInputElement>('[data-testid="note"]');
      expect(now).toBe(field);
      expect(now?.value).toBe('a made-up note');
      expect(app.view.container.querySelector('[data-settings-back]')?.textContent).toContain('Read again');
    } finally {
      await app.view.unmount();
    }
  }, 60_000);

  test('an untouched field of the same page is mounted anew (the control: the remount is real)', async () => {
    const app = await bootApp({ surfaces: [notesEntry], machines: [MACHINE], path: `/d/${MACHINE}/settings/notes/field` });
    try {
      await pass(MACHINE_AWAY_MS + 500);
      const field = app.view.container.querySelector('[data-testid="note"]');
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(800);
      expect(field?.isConnected).toBe(false);
      expect(app.view.container.querySelector('[data-testid="note"]')).not.toBeNull();
    } finally {
      await app.view.unmount();
    }
  }, 60_000);
});

describe('saved ferret rows win over the offline sentence', () => {
  test('rows read while the machine was there stay on screen after it is gone for longer than 3 s', async () => {
    const app = await bootApp({
      surfaces: generated.surfaces,
      machines: [MACHINE],
      path: `/d/${MACHINE}/ferrets`,
      answers: {
        'GET /v1/ferrets': [
          {
            id: 'f-nadia-1',
            name: 'nadia',
            role: 'lead',
            harness: 'claude-code',
            runner: 'tmux',
            runtime: 'claude-main',
            folder: '/home/example/projects/garden',
            state: 'idle',
            createdAt: '2026-01-01T00:00:00.000Z',
            stateAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
    });
    try {
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(1_000);
      expect(app.view.container.textContent).toContain('garden');
      await interact(async () => app.machine(MACHINE).transport.dropFeed());
      await pass(MACHINE_AWAY_MS + 1_000);
      expect(app.view.container.textContent).toContain('garden');
      expect(app.view.container.textContent).not.toContain('The ferret list can’t be read');
    } finally {
      await app.view.unmount();
    }
  }, 60_000);
});
