import { useEffect } from 'react';
import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { provideToShell } from '../../../src/connect/provides.ts';
import { PanelSlot } from '../../../src/shell/views.tsx';
import type { Mounted } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, settle } from './frame-fixtures.tsx';

/**
 * AN OPTIONAL PLACE LEFT OUT IN SILENCE (`PanelSlot quietWhenOff`): with two computers and a plugin off on ONE of them, the
 * chat of that computer drew the shell's red "X is off on this daemon." line over its message box, for a notice nobody asked
 * for. Quiet, the panel is left out there and stands in the other computer's chat; a page opened by name (no `quietWhenOff`)
 * still says why it is empty.
 */
let mounts = 0;
const pullsManifest = manifestOf('pulls', {
  ui: {
    screens: [{ id: 'chat', path: 'chat', nav: { label: 'Chat', order: 1 } }],
    // `pulls.ferret-pr` is one of the parts the chat's above-composer place always keeps (layout/required-parts.ts).
    panels: [{ id: 'ferret-pr', slot: 'conversation.above-composer', order: 10 }],
  },
});
const pulls = entryOf(
  pullsManifest,
  provideToShell(
    implementApp(pullsManifest, {
      build: () => ({
        screens: {
          chat: () => (
            <div>
              {(['d1', 'd2'] as const).map(daemon => (
                <section data-testid={`chat-${daemon}`} key={daemon}>
                  <PanelSlot daemon={daemon} quietWhenOff slot="conversation.above-composer" subject="f1" />
                </section>
              ))}
              <section data-testid="named-d1">
                <PanelSlot daemon="d1" slot="conversation.above-composer" subject="f1" />
              </section>
            </div>
          ),
        },
        panels: {
          'ferret-pr': () => {
            useEffect(() => {
              mounts += 1;
            }, []);
            return <p data-testid="pr-line">PR line</p>;
          },
        },
      }),
    }),
    {},
  ),
);

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const slotDrawn = (testid: string): boolean => document.querySelector(`[data-testid="${testid}"] [data-slot]`) !== null;

const within = (testid: string): string => document.querySelector(`[data-testid="${testid}"]`)?.textContent ?? '';

describe('a plugin that is off on one computer, in a place nobody asked for', () => {
  test('two computers, pulls off on d1: no line in the chat of d1, the panel stands in the chat of d2', async () => {
    const app = await bootApp({
      surfaces: [pulls],
      machines: ['d1', 'd2'],
      path: '/d/d2/chat',
      off: { d1: ['pulls'] },
    });
    view = app.view;
    await settle();
    expect(within('chat-d1')).toBe('');
    expect(within('chat-d2')).toContain('PR line');
  });

  test('a place that is not quiet (a page opened by name) still says why it is empty', async () => {
    const app = await bootApp({
      surfaces: [pulls],
      machines: ['d1', 'd2'],
      path: '/d/d2/chat',
      off: { d1: ['pulls'] },
    });
    view = app.view;
    await settle();
    expect(within('named-d1')).toContain('is off on this daemon');
  });

  test('one computer, nothing off: the panel is drawn as before', async () => {
    const app = await bootApp({ surfaces: [pulls], machines: ['d1', 'd2'], path: '/d/d2/chat' });
    view = app.view;
    await settle();
    expect(within('chat-d1')).toContain('PR line');
    expect(within('chat-d2')).toContain('PR line');
  });
});

describe('only a POSITIVE off leaves a panel out', () => {
  test('a computer that has not answered yet is not off: the quiet place holds what the other place holds', async () => {
    let answer: (value?: unknown) => void = () => undefined;
    const held = new Promise(resolve => {
      answer = resolve;
    });
    const app = await bootApp({
      surfaces: [pulls],
      machines: ['d1', 'd2'],
      path: '/d/d2/chat',
      off: { d1: ['pulls'] },
      holdInventory: held,
    });
    view = app.view;
    await settle();
    // Unread is QUIET, not off: the place is still there (its view is not taken out) as it is in the place that is not quiet.
    expect(slotDrawn('chat-d1')).toBe(true);
    expect(slotDrawn('named-d1')).toBe(true);
    answer();
    await settle();
    expect(slotDrawn('chat-d1')).toBe(false);
    expect(within('named-d1')).toContain('is off on this daemon');
  });

  test('a lost signal and its return keep the one mounted view: it is not taken out and put back', async () => {
    mounts = 0;
    const app = await bootApp({ surfaces: [pulls], machines: ['d1', 'd2'], path: '/d/d2/chat' });
    view = app.view;
    await settle();
    const before = mounts;
    expect(before).toBeGreaterThan(0);
    app.machine('d1').transport.dropFeed();
    await settle();
    app.machine('d1').transport.reconnect();
    await settle();
    expect(mounts).toBe(before);
    expect(within('chat-d1')).toContain('PR line');
  });
});
