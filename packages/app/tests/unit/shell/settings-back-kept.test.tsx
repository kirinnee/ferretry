import { describe, expect, test } from 'bun:test';
import { useEffect } from 'react';
import { implementApp } from '@ferretry/kernel/manifest';
import { generated } from '../../../src/generated/surfaces.ts';
import { MACHINE_AWAY_MS } from '../../../src/shell/settings-offline-line.tsx';
import { interact } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, pass } from './frame-fixtures.tsx';

/**
 * WHAT SOMEBODY TYPED IS NEVER LOST BY THE REMOUNT, and a saved ferret list still wins over the offline sentence.
 */

const MACHINE = 'ws';

/** The longest the lazily loaded Ferrets screen may take to appear on a busy machine; a screen that is there leaves the wait at once. */
const VIEW_WAIT_MS = 20_000;
/** The REAL clock in ms: `Date.now` and `performance.now` are the page clock here (it moves with every `pass`). */
const realNow = (): number => Number(process.hrtime.bigint() / 1_000_000n); // not-a-budget: the end of a wait for a lazy view, not a speed limit

const notes = manifestOf('notes', {
  ui: {
    settings: [
      { id: 'field', label: 'Notes field', order: 10, group: 'behaviour' },
      { id: 'other', label: 'Other notes', order: 11, group: 'behaviour' },
      { id: 'mine', label: 'Only this browser', order: 12, group: 'behaviour', scope: 'device' },
    ],
  },
});
/** How many times the field page was mounted: a healthy start is ONE, whatever the feed does. */
const mounts = { field: 0 };
const mine = { mounts: 0 };
const other = { mounts: 0 };
function OtherField() {
  useEffect(() => {
    other.mounts += 1;
  }, []);
  return <input data-testid="other" defaultValue="" />;
}
function MineField() {
  useEffect(() => {
    mine.mounts += 1;
  }, []);
  return <input data-testid="mine" defaultValue="" />;
}
function Field() {
  useEffect(() => {
    mounts.field += 1;
  }, []);
  return <input data-testid="note" defaultValue="" />;
}
const notesEntry = entryOf(
  notes,
  implementApp(notes, {
    build: () => ({
      screens: {},
      settings: { field: () => <Field />, other: () => <OtherField />, mine: () => <MineField /> },
    }),
  }),
);

describe('typed text is never lost by the remount', () => {
  test('a field typed into while the machine was away is the same field, with its text, when the machine is back', async () => {
    const app = await bootApp({
      surfaces: [notesEntry],
      machines: [MACHINE],
      path: `/d/${MACHINE}/settings/notes/field`,
    });
    try {
      await pass(MACHINE_AWAY_MS + 500);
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
    const app = await bootApp({
      surfaces: [notesEntry],
      machines: [MACHINE],
      path: `/d/${MACHINE}/settings/notes/field`,
    });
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
      // The Ferrets screen is fetched by a real import, which the page clock does not move: wait for it in real time.
      const asked = realNow();
      do await pass(1_000);
      while (!app.view.container.textContent?.includes('garden') && realNow() - asked < VIEW_WAIT_MS);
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

const boot = () => bootApp({ surfaces: [notesEntry], machines: [MACHINE], path: `/d/${MACHINE}/settings/notes/field` });
const field = (app: Awaited<ReturnType<typeof boot>>) =>
  app.view.container.querySelector<HTMLInputElement>('[data-testid="note"]');
const type = (input: HTMLInputElement | null, text: string) =>
  interact(() => {
    if (input === null) return;
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const backLine = (app: Awaited<ReturnType<typeof boot>>) => app.view.container.querySelector('[data-settings-back]');
const offline = (app: Awaited<ReturnType<typeof boot>>) =>
  app.view.container.querySelector('.fy-settings-page [data-settings-offline]');

describe('a healthy start is never "opened while away"', () => {
  test('the feed is live after 1 s: one mount, the same field, no line; the same with something typed in that second', async () => {
    mounts.field = 0;
    const app = await boot();
    try {
      await pass(1_000);
      const first = field(app);
      await type(first, 'a made-up note');
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(MACHINE_AWAY_MS + 500);
      expect(mounts.field).toBe(1);
      expect(field(app)).toBe(first);
      expect(first?.value).toBe('a made-up note');
      expect(backLine(app)).toBeNull();
      expect(offline(app)).toBeNull();
    } finally {
      await app.view.unmount();
    }
  }, 60_000);
});

describe('the "is back" line', () => {
  const awayAndTyped = async () => {
    const app = await boot();
    await pass(MACHINE_AWAY_MS + 500);
    await type(field(app), 'a made-up note');
    await interact(async () => app.machine(MACHINE).transport.openFeed());
    await pass(800);
    return app;
  };

  test('goes when the page changes: another page and back again is a fresh page with no line', async () => {
    const app = await awayAndTyped();
    try {
      expect(backLine(app)).not.toBeNull();
      await interact(() => app.view.container.querySelector<HTMLAnchorElement>('a[href*="notes/other"]')?.click());
      await pass(500);
      await interact(() => app.view.container.querySelector<HTMLAnchorElement>('a[href*="notes/field"]')?.click());
      await pass(500);
      expect(field(app)).not.toBeNull();
      expect(backLine(app)).toBeNull();
    } finally {
      await app.view.unmount();
    }
  }, 60_000);

  test('is the only line: while the machine is away again only the offline line stands, and the other comes back after', async () => {
    const app = await awayAndTyped();
    try {
      expect(backLine(app)).not.toBeNull();
      await interact(async () => app.machine(MACHINE).transport.dropFeed());
      await pass(MACHINE_AWAY_MS + 500);
      expect(offline(app)).not.toBeNull();
      expect(backLine(app)).toBeNull();
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(800);
      expect(offline(app)).toBeNull();
      expect(backLine(app)).not.toBeNull();
    } finally {
      await app.view.unmount();
    }
  }, 60_000);
});

describe('it heals more than once, leaves this-browser pages alone, and puts the focus back', () => {
  test('back for 0.4 s, away 2 s, back for good: mounted anew at each return, and forgotten once the machine stayed 3 s', async () => {
    mounts.field = 0;
    const app = await boot();
    try {
      await pass(MACHINE_AWAY_MS + 500);
      expect(mounts.field).toBe(1);
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(400);
      expect(mounts.field).toBe(2);
      await interact(async () => app.machine(MACHINE).transport.dropFeed());
      await pass(2_000);
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(400);
      expect(mounts.field).toBe(3);
      // The machine stays: the page is forgiven; a later drop and return leaves it alone.
      await pass(MACHINE_AWAY_MS + 500);
      await interact(async () => app.machine(MACHINE).transport.dropFeed());
      await pass(MACHINE_AWAY_MS + 500);
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(800);
      expect(mounts.field).toBe(3);
    } finally {
      await app.view.unmount();
    }
  }, 60_000);

  test('an "only this browser" page is left alone completely: no mount, no line, even with something typed', async () => {
    mine.mounts = 0;
    const app = await bootApp({
      surfaces: [notesEntry],
      machines: [MACHINE],
      path: `/d/${MACHINE}/settings/notes/mine`,
    });
    try {
      await pass(MACHINE_AWAY_MS + 500);
      const input = app.view.container.querySelector<HTMLInputElement>('[data-testid="mine"]');
      expect(input).not.toBeNull();
      await type(input, 'a made-up note');
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(800);
      expect(mine.mounts).toBe(1);
      expect(app.view.container.querySelector('[data-testid="mine"]')).toBe(input);
      expect(backLine(app)).toBeNull();
    } finally {
      await app.view.unmount();
    }
  }, 60_000);

  test('after "Read again" the focus is on the page\u2019s section, not on the body', async () => {
    const app = await boot();
    try {
      await pass(MACHINE_AWAY_MS + 500);
      await type(field(app), 'a made-up note');
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(800);
      await interact(() => {
        const button = app.view.container.querySelector<HTMLButtonElement>('[data-settings-read-again]');
        button?.focus();
        button?.click();
      });
      await pass(300);
      expect(backLine(app)).toBeNull();
      expect(document.activeElement).toBe(app.view.container.querySelector('.fy-settings-page'));
    } finally {
      await app.view.unmount();
    }
  }, 60_000);
});

describe('the second page opened while the machine is away is healed too', () => {
  const click = (app: Awaited<ReturnType<typeof boot>>, to: string) =>
    interact(() => app.view.container.querySelector<HTMLAnchorElement>(`a[href*="notes/${to}"]`)?.click());

  test('away with the line on page X, go to page Y, the machine is back: Y is mounted anew and reads', async () => {
    other.mounts = 0;
    const app = await boot();
    try {
      await pass(MACHINE_AWAY_MS + 500);
      await click(app, 'other');
      await pass(500);
      expect(other.mounts).toBe(1);
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(400);
      expect(other.mounts).toBe(2);
    } finally {
      await app.view.unmount();
    }
  }, 60_000);

  test('X, then Y, then X again while away: the machine is back and X is mounted anew', async () => {
    mounts.field = 0;
    const app = await boot();
    try {
      await pass(MACHINE_AWAY_MS + 500);
      await click(app, 'other');
      await pass(300);
      await click(app, 'field');
      await pass(300);
      expect(mounts.field).toBe(2);
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(400);
      expect(mounts.field).toBe(3);
    } finally {
      await app.view.unmount();
    }
  }, 60_000);
});

describe('the ferret list reads again by itself when the machine is back', () => {
  test('no saved rows, away 4 s, back: the rows are there without a press and the sentence is gone', async () => {
    let release: () => void = () => undefined;
    const app = await bootApp({
      surfaces: generated.surfaces,
      machines: [MACHINE],
      path: `/d/${MACHINE}/ferrets`,
      holdReads: new Promise<void>(resolve => {
        release = resolve;
      }),
      answers: {
        'GET /v1/ferrets': [
          {
            id: 'f-nadia-2',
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
      const words = (): string => app.view.container.textContent ?? '';
      await pass(MACHINE_AWAY_MS + 1_000);
      expect(words()).toContain('The ferret list can’t be read until it is back.');
      expect(words()).not.toContain('garden');
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      release();
      await pass(1_500);
      expect(words()).toContain('garden');
      expect(words()).not.toContain('The ferret list can’t be read');
      expect(words()).not.toContain('Reading ferrets…');
    } finally {
      await app.view.unmount();
    }
  }, 60_000);
});
