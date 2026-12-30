/**
 * The model list of the pinned Codex, driven by this plugin over a real terminal: every model it shows is reached, those the
 * window hides and those no digit reaches included, and a change that stops half-way leaves the list closed.
 *
 * The pane below says "at the prompt" at every look, as a reader does that knows nothing of lists: only what the list itself
 * shows may decide. A later Codex that draws its list, its cursor or its closing line another way turns this red. No login, a
 * loopback model that is never asked anything.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RuntimeSwitchPane } from '@ferretry/core-ferrets/contract';
import { codexRuntimeSwitch } from '../../daemon/lib/ferret-runtime-switch.ts';
import { parseCodexPickerScreen } from '../../daemon/lib/picker-screen.ts';
import { binary, skipSit } from '../support/sit-binary.ts';

const sleeper = { sleep: async (ms: number) => await Bun.sleep(ms) };

describe.skipIf(skipSit)('the model list of the pinned Codex', () => {
  let root: string;
  let server: ReturnType<typeof Bun.serve>;
  const tmux = (...args: string[]): string => {
    const ran = Bun.spawnSync(['tmux', '-S', join(root, 'tmux.sock'), '-f', '/dev/null', ...args]);
    if (ran.exitCode !== 0) throw new Error(`tmux ${args[0]}: ${ran.stderr.toString()}`);
    return ran.stdout.toString();
  };
  const screen = () => tmux('capture-pane', '-p', '-t', 'codex');
  const until = async (holds: (shown: string) => boolean, what: string): Promise<string> => {
    for (let look = 0; look < 300; look++) {
      const shown = screen();
      if (holds(shown)) return shown;
      await Bun.sleep(100);
    }
    throw new Error(`Codex never showed ${what}:\n${screen()}`);
  };
  const pane: RuntimeSwitchPane = {
    observe: async () => ({ alive: true, dead: false, promptReady: true, visible: screen() }),
    command: async text => {
      tmux('send-keys', '-t', 'codex', '-l', text);
      await until(shown => shown.includes(text), 'the typed command');
      await Bun.sleep(300);
      tmux('send-keys', '-t', 'codex', 'Enter');
      return 'handled-local';
    },
    key: async key => void tmux('send-keys', '-t', 'codex', key),
    pickerKey: async key => void tmux('send-keys', '-t', 'codex', key),
    stop: async () => undefined,
  };
  const build = () => codexRuntimeSwitch({ choices: { get: async () => [] }, sleeper, binaryName: 'fy' })(pane);
  const idle = async () => await until(shown => /^› (?!\d)/mu.test(shown) && !shown.includes('esc back'), 'its prompt');

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'fy-model-list-sit-'));
    const work = join(root, 'work');
    const codexHome = join(root, 'codex-home');
    for (const folder of [work, codexHome]) mkdirSync(folder);
    server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json({ models: [], data: [] }) });
    writeFileSync(
      join(codexHome, 'config.toml'),
      `model = "gpt-6.1-sol"\nmodel_provider = "fake"\ncheck_for_update_on_startup = false\n[projects."${work}"]\ntrust_level = "trusted"\n[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${server.port}/v1"\nenv_key = "FAKE_KEY"\nwire_api = "responses"\n[analytics]\nenabled = false\n[features]\nplugins = false\napps = false\nresponses_websockets = false\nresponses_websockets_v2 = false\n`,
    );
    const env = [`HOME=${root}`, `CODEX_HOME=${codexHome}`, 'FAKE_KEY=x', 'TERM=xterm-256color', 'LANG=C.UTF-8'];
    // 80 by 24, the smallest usual window: the list wraps its words there and hides the most.
    const start = ['new-session', '-d', '-s', 'codex', '-x', '80', '-y', '24', '-c', work];
    tmux(...start, 'env', '-i', ...env, 'PATH=/usr/bin:/bin', binary as string, '--no-daemon');
    await idle();
    await Bun.sleep(1500);
  }, 60_000);
  afterAll(() => {
    try {
      tmux('kill-server');
    } finally {
      void server?.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('reaches every model of the list, by its digit or by walking to it, and Codex says it runs it', async () => {
    // The list as a person walks it: from the row in force down until it comes round.
    await pane.command('/model');
    await until(shown => parseCodexPickerScreen(shown).kind === 'all-models', 'its model list');
    const names: string[] = [];
    for (let step = 0; step < 60; step++) {
      const marked = parseCodexPickerScreen(screen()).marked?.name;
      if (marked === undefined || names.includes(marked)) break;
      names.push(marked);
      tmux('send-keys', '-t', 'codex', 'Down');
      await until(shown => parseCodexPickerScreen(shown).marked?.name !== marked, `a row after ${marked}`);
    }
    tmux('send-keys', '-t', 'codex', 'Escape');
    await idle();
    // Fewer than ten would prove nothing of the rows no digit reaches.
    expect(names.length).toBeGreaterThan(9);

    for (const name of names) {
      const driver = build().catalogs.pickerDriver?.(
        {
          openPicker: async () => await pane.command('/model'),
          readPane: async () => await pane.observe(),
          sendKey: async key => await pane.pickerKey(key as Parameters<typeof pane.pickerKey>[0]),
        },
        sleeper,
      );
      await driver?.drive({ model: name.toLowerCase(), rowName: name, effort: 'high' });
      const shown = await until(text => text.includes(`${name} high`), `${name} in its status line`);
      expect(parseCodexPickerScreen(shown).kind).toBe('none');
    }
  }, 240_000);

  test('closes the list after a change that stopped half-way, the cursor on the last row', async () => {
    await pane.command('/model');
    await until(shown => parseCodexPickerScreen(shown).kind === 'all-models', 'its model list');
    for (let step = 0; step < 9; step++) {
      tmux('send-keys', '-t', 'codex', 'Down');
      await Bun.sleep(150);
    }
    const recovery = await build().quirks.recoverFromFailedDrive('ignored', new Error('stopped'));
    expect(recovery.kind).toBe('recovered');
    await idle();
  }, 60_000);
});
