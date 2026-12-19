/**
 * The browser entry for the 300 ms wait gate on Conversation's two read statuses, over the REAL components and the real
 * stylesheet, every frame sampled: the composer's "Searching…" suggestion row and the current-session search's indexing
 * spinner and line.
 *
 *   ?theme=<family>-<mode>   ?scene=popover|search
 *
 * The read is HELD: it answers only when the test calls `window.__wait.answer()`, never on a timer, so how long it "took"
 * is the test's to choose (it drives the page's animation clock, which the gate runs on) and a loaded runner cannot make a
 * 250 ms read late. `window.__wait.present()` says a status element is in the DOM; `window.__wait.visible()` says one
 * is painted: its computed opacity, and every ancestor's, is above zero.
 */

import { useEffect, useRef, useState } from 'react';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createRoot } from 'react-dom/client';
import {
  ComposerAutocompletePopover,
  type ComposerAutocompleteSurface,
} from '../../../../app/composer/composer-autocomplete-popover.tsx';
import { ConversationClientProvider } from '../../../../app/client.ts';
import {
  SessionSearchControl,
  SessionSearchProvider,
  type FerretSearchScope,
} from '../../../../app/search/session-search.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'popover';

/** The one held read: what answers it. */
const held = { answer: (): void => undefined };

const SURFACE: ComposerAutocompleteSurface = {
  open: true,
  status: 'loading',
  provider: null,
  match: null,
  candidates: [],
  activeIndex: -1,
  contextLabel: 'Files',
  listboxId: 'wait-gate-listbox',
  accept: () => undefined,
};

/** The read's answer: one suggestion (an empty answer would draw its own "Nothing matches yet" status row). */
const ANSWERED: ComposerAutocompleteSurface = {
  ...SURFACE,
  status: 'ready',
  activeIndex: 0,
  candidates: [
    { id: 'command-compact', kind: 'command', label: 'compact', detail: 'Free up context', replacement: '/compact' },
  ],
};

function Popover() {
  const [waiting, setWaiting] = useState(true);
  useEffect(() => {
    held.answer = () => setWaiting(false);
  }, []);
  return (
    <div style={{ position: 'relative', height: 260, width: 360 }}>
      <ComposerAutocompletePopover surface={waiting ? SURFACE : ANSWERED} />
    </div>
  );
}

const SCOPE: FerretSearchScope = { daemon: 'wait-daemon', ferret: 'ferret-a' };
/** A hand-rolled client (the shared fake pulls Node modules into the browser bundle): its one read answers when told. */
const client = {
  call: () =>
    new Promise(resolve => {
      held.answer = () =>
        resolve({ v: 1, sessionId: 'ferret-a', root: '/work/a', files: [], coverage: 'complete', skipped: [] });
    }),
  subscribe: () => () => undefined,
} as unknown as PluginClient;

function Search() {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector('input')?.focus();
  }, []);
  return (
    <ConversationClientProvider client={client}>
      <SessionSearchProvider cards={{ state: 'ready', error: null, cards: [] }} scope={SCOPE}>
        <div ref={box} style={{ position: 'relative', width: 360 }}>
          <SessionSearchControl />
        </div>
      </SessionSearchProvider>
    </ConversationClientProvider>
  );
}

const LOADERS: Record<string, string> = {
  popover: '.fy-ac-state[role="status"]',
  search: '[data-search-indexing], [data-session-search-popup] [role="status"]',
};
const LOADER = LOADERS[scene] ?? LOADERS.popover;

const statuses = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(LOADER as string)];
(window as unknown as { __wait: unknown }).__wait = {
  answer: () => held.answer(),
  present: () => statuses().length > 0,
  visible: () =>
    statuses().some(element => {
      for (let node: HTMLElement | null = element; node !== null; node = node.parentElement)
        if (Number(getComputedStyle(node).opacity) <= 0.01) return false;
      return true;
    }),
};

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<div className="p-4">{scene === 'search' ? <Search /> : <Popover />}</div>);
