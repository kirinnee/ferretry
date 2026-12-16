import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TmuxSendTerminal } from '../../../../src/adapters/session/send/tmux-send-terminal.ts';
import type { TmuxController } from '../../../../src/lib/index.ts';
import { promptIsReady } from '../../../../src/lib/tmux/index.ts';

const FIXTURES = join(import.meta.dir, '../../../fixtures/composer');

/** A recorded pane and where its cursor was. */
export interface RealPane {
  readonly visible: string;
  readonly cursorX: number;
  readonly cursorY: number;
}

/** What a test may change about a recorded pane: where the cursor sits, or how the screen is drawn. */
export interface RealPaneChange {
  readonly cursor?: readonly [x: number, y: number];
  readonly visible?: (visible: string) => string;
}

/** A real pane (codex-cli 0.166.0 at 80x24 unless named `claude-…`), with its cursor, as the daemon reads it. */
export function capture(state: string, change: RealPaneChange = {}): RealPane {
  const name = state.startsWith('claude-') ? state : `codex-0.166.0-${state}`;
  const [x, y] = readFileSync(join(FIXTURES, `${name}.cursor`), 'utf8')
    .trim()
    .split('|');
  const visible = readFileSync(join(FIXTURES, `${name}.txt`), 'utf8');
  return {
    visible: change.visible === undefined ? visible : change.visible(visible),
    cursorX: change.cursor?.[0] ?? Number(x),
    cursorY: change.cursor?.[1] ?? Number(y),
  };
}

/** Just the controller verbs this adapter's observe, clear and submit use, answering one pane. */
export function terminalOverPane(pane: RealPane): { readonly terminal: TmuxSendTerminal; readonly keys: string[] } {
  const keys: string[] = [];
  const tmux = {
    state: async () => ({
      alive: true,
      dead: false,
      promptReady: promptIsReady(pane.visible, pane.cursorY, pane.cursorX),
      history: '',
      ...pane,
    }),
    rows: async () => undefined,
    sendKey: async (_session: string, key: string) => void keys.push(key),
  } as unknown as TmuxController;
  const terminal = new TmuxSendTerminal(
    tmux,
    async () => 'pane',
    {} as never,
    {} as never,
    async () => undefined,
    { clearMargin: 2, submitPolls: 2, pollMs: 0 },
  );
  return { terminal, keys };
}
