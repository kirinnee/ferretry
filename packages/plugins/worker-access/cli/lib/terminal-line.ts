import type { PluginClient, PluginSocket } from '@ferretry/kernel/manifest';
import { type LineFromPane, type LineToPane, LineToPaneSchema } from '../../contract/index.ts';

const LINE_SOCKET = 'GET /v1/worker-access/terminal-line';

/** The terminal this program stands in. */
export interface OwnTerminal {
  /** Every key comes as it is, also the ones a terminal acts on itself. */
  raw(): void;
  size(): { readonly cols: number; readonly rows: number };
  onSize(listener: () => void): void;
  onTyped(listener: (bytes: Uint8Array) => void): void;
  print(bytes: Uint8Array | string): void;
  /** Listens no more: a program that still waits for a key never ends. */
  close(): void;
}

export interface TerminalLinePorts {
  readonly client: Pick<PluginClient, 'socket'>;
  readonly terminal: OwnTerminal;
  /** Reads the word and takes the file away. */
  readonly word: (path: string) => Promise<string>;
  /** The answer calls it off. */
  readonly after: (ms: number, run: () => void) => () => void;
}

/** How long the last line stays to be read. */
const LAST_LINE_MS = 10 * 60_000;
/** Typed on its way while the end came: no key for closing. */
const NO_KEY_YET_MS = 1_000;
/** One frame of the socket holds 64 KiB. */
const PART_BYTES = 32 * 1024;
/** What a program there may have left behind: its second screen, its colours, a part of the screen that scrolls alone, a hidden cursor. */
const PLAIN_AGAIN =
  '\u001b[?1049l\u001b[0m\u001b7\u001b[r\u001b8\u001b[?25h\u001b[?2004l\u001b[?1000l\u001b[?1002l\u001b[?1003l';
const GONE =
  'The Ferretry daemon here ended or was updated, and the line with it. What ran on that computer is ended there.';

const lineOf = (frame: string): LineToPane | undefined => {
  try {
    return LineToPaneSchema.safeParse(JSON.parse(frame)).data;
  } catch {
    return undefined;
  }
};

/** Carries one live terminal between this pane and the daemon, to its end. There is no shell under it. */
export async function terminalLine(ports: TerminalLinePorts, path: string): Promise<number> {
  const { terminal } = ports;
  const last = await new Promise<string>(done => {
    void (async () => {
      const word = await ports.word(path);
      const open = ports.client.socket?.bind(ports.client);
      if (open === undefined) return done('This fy has no way to open the line.');
      terminal.raw();
      let over: string | undefined;
      let isOpen = false;
      const early: Uint8Array[] = [];
      const socket: PluginSocket = open(
        LINE_SOCKET,
        {},
        {
          onOpen: () => {
            isOpen = true;
            say({ t: 'hello', word, ...terminal.size() });
            for (const bytes of early.splice(0)) type(bytes);
          },
          onFrame: frame => {
            if (typeof frame !== 'string') return terminal.print(frame);
            const said = lineOf(frame);
            if (said?.t === 'said') terminal.print(`\r\n[fy] ${said.line}\r\n`);
            if (said?.t === 'over') over = said.line;
          },
          onClose: () => {
            over ??= GONE;
            done(over);
          },
        },
      );
      const type = (bytes: Uint8Array): void => {
        for (let at = 0; at < bytes.length; at += PART_BYTES) socket.send(bytes.subarray(at, at + PART_BYTES));
      };
      const say = (frame: LineFromPane): void => socket.send(JSON.stringify(frame));
      terminal.onSize(() => {
        if (isOpen) say({ t: 'size', ...terminal.size() });
      });
      terminal.onTyped(bytes => {
        if (over !== undefined) return;
        // A ferret types as soon as it has opened it.
        if (isOpen) type(bytes);
        else early.push(bytes.slice());
      });
    })().catch(() => done('This terminal can not be opened: its word is not there.'));
  });
  terminal.print(`${PLAIN_AGAIN}\r\n[fy] ${last}\r\n[fy] Press a key to close this terminal.\r\n`);
  let long = (): void => undefined;
  await new Promise<void>(done => {
    long = ports.after(LAST_LINE_MS, done);
    ports.after(NO_KEY_YET_MS, () => terminal.onTyped(() => done()));
  });
  long();
  terminal.close();
  return 0;
}
