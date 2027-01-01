/**
 * TERMINALS OVER THE SHELL'S PER-DAEMON CLIENT (§9.6).
 *
 * In 5.0 a half talks to its daemon only through the client the shell builds for it: the client is already that one
 * daemon's, guarded by the inventory hash, and it reaches routes and sockets by their manifest KEY. These adapters
 * give today's deck and Settings tab what they were given before (their `dependencies` and `createClient`), calling
 * the same routes the same way, so the views themselves are unchanged.
 *
 * Every answer is parsed with the contract's schema before use, exactly as `web-terminals.ts` parses it.
 */
import type { EndpointsClient, PluginClient } from '@ferretry/kernel/manifest';
import { TerminalChanged, TerminalIdSchema, type TerminalsEndpoints } from '../../contract/index.ts';
import type { TerminalDeckDependencies, TerminalDeckHost } from '../components/session-terminal-deck.tsx';
import {
  closeSessionTerminal,
  createSessionTerminal,
  listSessionTerminals,
  renameSessionTerminal,
  TERMINAL_STREAM_ROUTE,
  type TerminalStream,
  type TerminalStreamHandlers,
} from './web-terminals.ts';

/**
 * The close code a stream is handed to the deck as when the carrier reports none: the browser's own "abnormal
 * closure", which the deck's reopen policy retries with backoff, as it did for a dropped socket before. A code the
 * daemon DID end the stream with (`1008` and `1009` are its refusals) is handed over as it came and is final.
 */
export const STREAM_DROPPED_CODE = 1006;

/**
 * "This daemon is reachable again": the shell client's event feed going live (the client is already that one daemon's, so
 * the deck's `daemon` argument names nothing more). A pane waiting out its reopen backoff reopens at once.
 */
const recoveredOn =
  (feed: NonNullable<PluginClient['feed']>): NonNullable<TerminalDeckDependencies['onRecovered']> =>
  (_daemon, listener) =>
    feed.subscribeLive(live => {
      if (live) listener();
    });

/** A shell of THIS ferret ended: the daemon's `terminals.changed` event, change `closed` (closed, reclaimed or its shell exited). */
const endedOn =
  (client: PluginClient): NonNullable<TerminalDeckDependencies['onTerminalEnded']> =>
  (_daemon, scope, listener) =>
    client.subscribe(TerminalChanged, event => {
      if (event.change === 'closed' && event.ferret === scope.sessionId) listener(event.terminal);
    });

/** A shell of THIS ferret opened (a person, a ferret or the CLI made it): the daemon's `terminals.changed` event, change `opened`. */
const openedOn =
  (client: PluginClient): NonNullable<TerminalDeckDependencies['onTerminalOpened']> =>
  (_daemon, scope, listener) =>
    client.subscribe(TerminalChanged, event => {
      if (event.change === 'opened' && event.ferret === scope.sessionId) listener(event.terminal);
    });

/** Somebody's hands on a shell of THIS ferret changed, or the person is asked for theirs: every other change of `terminals.changed`. */
const handsOn =
  (client: PluginClient): NonNullable<TerminalDeckDependencies['onTerminalHands']> =>
  (_daemon, scope, listener) =>
    client.subscribe(TerminalChanged, event => {
      if (event.change !== 'opened' && event.change !== 'closed' && event.ferret === scope.sessionId) listener();
    });

/** Today's deck dependencies, over the shell client. */
export const pluginTerminalDeckDependencies = (
  client: PluginClient,
  host: TerminalDeckHost,
): TerminalDeckDependencies => ({
  list: (daemon, scope, options) => listSessionTerminals(client, daemon, scope, options),
  create: (daemon, scope) => createSessionTerminal(client, daemon, scope),
  rename: (daemon, scope, id, title) => renameSessionTerminal(client, daemon, scope, id, title),
  close: (daemon, scope, id) => closeSessionTerminal(client, daemon, scope, id),
  attach: async (_daemon, scope, terminalId, handlers) =>
    openPluginStream(client, scope.sessionId, TerminalIdSchema.parse(terminalId), handlers),
  onTerminalEnded: endedOn(client),
  onTerminalOpened: openedOn(client),
  onTerminalHands: handsOn(client),
  ...(client.feed === undefined ? {} : { onRecovered: recoveredOn(client.feed) }),
  ...host,
});

/**
 * One terminal's stream as one socket on the shell client. Bytes are the shell's output; a text frame on this route
 * is the daemon speaking a shape this stream does not have, so it is dropped rather than drawn (today's rule).
 *
 * The viewer is told it is open when the daemon ACCEPTS the stream (a frame sent before is dropped), and told how it
 * closed with the stream's own code: a close the carrier reports without one is a drop and is retried.
 */
function openPluginStream(
  client: PluginClient,
  ferretId: string,
  terminalId: string,
  handlers: TerminalStreamHandlers,
): TerminalStream {
  if (client.socket === undefined) throw new Error('this client cannot open a terminal stream');
  const socket = client.socket(
    TERMINAL_STREAM_ROUTE,
    { ferretId, terminalId },
    {
      onOpen: () => handlers.onOpen(),
      onFrame: frame => {
        if (frame instanceof Uint8Array) handlers.onBytes(frame);
      },
      onClose: (reason, code) => handlers.onClosed(code ?? STREAM_DROPPED_CODE, reason),
    },
  );
  return {
    write: bytes => socket.send(bytes),
    control: text => socket.send(text),
    close: (code, reason) => socket.close(code, reason),
  };
}

/** The Terminals routes as calls: the Settings tabs read them, and the deck's helpers call them over the same client. */
export type TerminalsApi = EndpointsClient<typeof TerminalsEndpoints>;
