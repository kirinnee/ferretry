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

describe('a plugin that is CLOSED on one computer because the app and the computer are different builds', () => {
  const open = async () => {
    const app = await bootApp({
      surfaces: [pulls],
      machines: ['d1', 'd2'],
      path: '/d/d2/chat',
      closed: { d1: ['pulls'] },
    });
    view = app.view;
    await settle();
    return app;
  };

  test('a place nobody asked for says nothing: the one line at the top of the page says it for every closed part', async () => {
    const app = await open();
    expect(app.runtime.partsClosed('d1')).toEqual(['pulls']);
    expect(app.runtime.partsClosed('d2')).toEqual([]);
    expect(within('chat-d1')).toBe('');
    expect(slotDrawn('chat-d1')).toBe(false);
    expect(within('chat-d2')).toContain('PR line');
  });

  test('a page opened by name still says why it is empty', async () => {
    await open();
    expect(within('named-d1')).toContain('pulls is closed until this computer is updated');
  });

  test('once both are the same build the panel stands there, with no load of the page', async () => {
    const app = await open();
    app.machine('d1').closed.clear();
    await app.reread('d1');
    expect(within('chat-d1')).toContain('PR line');
  });
});

describe('only a POSITIVE off leaves a panel out', () => {
  test('a computer that has not answered yet is not off: nothing is left out for it (the rule PanelSlot asks)', async () => {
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
    expect(app.runtime.pluginOff('d1', 'pulls')).toBe(false);
    answer();
    await settle();
    expect(app.runtime.pluginOff('d1', 'pulls')).toBe(true);
    expect(app.runtime.pluginOff('d2', 'pulls')).toBe(false);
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
