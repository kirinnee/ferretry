/**
 * The browser entry for "a terminal whose font arrives LATE": the plugin's real `SessionTerminalDeck` over a real xterm, with a
 * scripted stream (no daemon, no socket, no network) that prints a few lines and records every control frame the deck sends.
 *
 * `window.__terminal` is the emulator, `window.__controls` the frames the deck sent to the stream, and `window.__shown` is set once
 * the first line is on screen. The page's stylesheet is the app's own; nothing here waits on a font.
 *
 * The theme's monospace stack is replaced by one name no machine has, so the terminal draws on the bundled face or, until it
 * arrives, the host's generic `monospace` — whatever a box with JetBrains Mono installed would otherwise have answered with.
 */
import { createRoot } from 'react-dom/client';
import { browserTerminalDeckHost, SessionTerminalDeck } from '../../../../app/components/session-terminal-deck.tsx';
import { daemonConnection, daemonSessionScope } from '../../../../app/shell.ts';
import { fakeDeck, terminalListing, terminalView } from '../../../support/app/terminal-deck.ts';

document.documentElement.style.setProperty('--font-mono', '"No Such Terminal Face"');
const connection = daemonConnection('font-daemon');
const scope = daemonSessionScope(connection, 'font-session');
const controls: string[] = [];
const lines = [
  'Synthetic terminal output',
  'review@localhost:~/synthetic$ bun dev',
  '0123456789  iiiiiiiiii  WWWWWWWWWW',
];
const host = browserTerminalDeckHost();
const deck = fakeDeck(
  async () => terminalListing([terminalView('font-terminal', { title: 'Font shell' }, 'font-session')], 'font-session'),
  {
    ...host,
    loadXterm: async () => {
      const modules = await host.loadXterm();
      class ObservedTerminal extends modules.Terminal {
        constructor(options: ConstructorParameters<typeof modules.Terminal>[0]) {
          super(options);
          Object.assign(window, { __terminal: this });
        }
      }
      return { ...modules, Terminal: ObservedTerminal };
    },
    attach: async (_daemon, _scope, _id, handlers) => {
      setTimeout(() => {
        handlers.onOpen();
        handlers.onBytes(new TextEncoder().encode(`${lines.join('\r\n')}\r\n`));
        Object.assign(window, { __shown: true });
      }, 0);
      return { write: () => {}, control: text => controls.push(text), close: () => {} };
    },
  },
);
Object.assign(window, { __controls: controls });
createRoot(document.getElementById('root') as HTMLElement).render(
  <main style={{ width: 780, padding: 24 }}>
    <div style={{ display: 'flex', flexDirection: 'column', height: 330 }}>
      <SessionTerminalDeck connection={connection} scope={scope} dependencies={deck.dependencies} cwd="~/synthetic" />
    </div>
  </main>,
);
