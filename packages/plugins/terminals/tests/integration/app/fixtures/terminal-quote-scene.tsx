/**
 * The browser entry for "words of a terminal are quoted": the REAL deck with the REAL emulator beside a message box, and the app's own Quote button.
 * The daemon is a stand-in that prints made-up lines, one with a hidden word in it (SGR 8).
 *
 *   ?mode=dark|light
 */
import { registerComposerQuoteTarget, setForegroundPinScope } from '@ferretry/app';
import { QuoteSelection, WithViewPlace } from '@ferretry/app/testing/router';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { browserTerminalDeckHost, SessionTerminalDeck } from '../../../../app/components/session-terminal-deck.tsx';
import { daemonConnection, daemonSessionScope } from '../../../../app/shell.ts';
import { fakeDeck, terminalListing, terminalView } from '../../../support/app/terminal-deck.ts';

const mode = new URLSearchParams(window.location.search).get('mode') === 'light' ? 'light' : 'dark';
Object.assign(document.documentElement.dataset, {
  theme: `watercolour-${mode}`,
  style: 'paint',
  palette: 'watercolour',
  mode,
});

// The board of names a plugin half is handed is not the shell's: the deck must take the machine from the view's place.
const daemon = daemonConnection('this-daemon');
const scope = daemonSessionScope(daemon, 'zoe');
const BOX = { daemonId: 'garden', ferretId: 'zoe' };
const deck = fakeDeck(
  async () => terminalListing([terminalView('aaaa1111', { title: 'dev server', name: 'dev' })], 'zoe'),
  { loadXterm: browserTerminalDeckHost().loadXterm },
);
const print = setInterval(() => {
  const [stream] = deck.sockets;
  if (stream === undefined) return;
  clearInterval(print);
  stream.emit('open');
  const text = [
    '$ bun run build',
    'compiled 214 files in 3.1 s',
    'code \u001b[8mhidden-word\u001b[0m accepted',
    'warning: the badge colour is not in the palette',
    '$ ',
  ].join('\r\n');
  stream.emit('message', { data: new TextEncoder().encode(text).buffer });
}, 50);

function Box() {
  const [draft, setDraft] = useState('');
  useEffect(() => {
    let now = '';
    const dispose = registerComposerQuoteTarget({
      ...BOX,
      draft: () => now,
      replaceDraft: next => {
        now = next;
        setDraft(next);
      },
    });
    setForegroundPinScope(BOX);
    return dispose;
  }, []);
  return (
    <textarea
      aria-label="Message"
      className="h-40 w-full rounded-control border border-border bg-surface p-sm text-fg"
      onChange={event => setDraft(event.target.value)}
      value={draft}
    />
  );
}

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <WithViewPlace place={{ daemon: 'garden', machine: 'Garden' } as never}>
      <div className="mx-auto flex max-w-[1280px] flex-col gap-md bg-bg p-md">
        <div style={{ display: 'flex', height: 480 }}>
          <SessionTerminalDeck connection={daemon} cwd="/work" dependencies={deck.dependencies} scope={scope} />
        </div>
        <Box />
        <QuoteSelection />
      </div>
    </WithViewPlace>,
  );
