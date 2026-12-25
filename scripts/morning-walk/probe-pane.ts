/** Probe: how the daemon's own pane readers see the stand-in's painted screen (run on a server; prints, never fails). */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import {
  idlePromptShown,
  paneActiveWork,
  paneBlockingPrompt,
  parsePaneMetadata,
  promptIsReady,
} from '../../packages/plugins/terminals/daemon/lib/tmux/pane.ts';
import { readComposer } from '../../packages/plugins/terminals/daemon/lib/tmux/composer-screen.ts';

const sock = `/tmp/probe-${process.pid}.sock`;
const standin = join(import.meta.dir, 'standin.ts');
const tmux = (...args: string[]) => spawnSync('tmux', ['-S', sock, ...args], { encoding: 'utf8' });
for (const [w, h] of [
  [100, 30],
  [200, 50],
  [80, 24],
] as const) {
  tmux('kill-server');
  tmux(
    'new-session',
    '-d',
    '-x',
    String(w),
    '-y',
    String(h),
    `CLAUDE_CONFIG_DIR=/tmp/probe-cc bun ${standin} --session-id 33333333-3333-3333-3333-333333333333`,
  );
  await Bun.sleep(2500);
  for (const typed of ['', 'hello there']) {
    if (typed !== '') tmux('send-keys', '-l', typed);
    await Bun.sleep(600);
    const pane = tmux('capture-pane', '-p').stdout;
    const meta = parsePaneMetadata(
      tmux('display', '-p', '#{pane_dead}|#{pane_dead_status}|#{cursor_x}|#{cursor_y}|#{pane_height}|#{pane_width}')
        .stdout,
    );
    console.log(
      `PROBE ${w}x${h} typed="${typed}" cursor=${meta.cursorX},${meta.cursorY} ready=${promptIsReady(pane, meta.cursorY, meta.cursorX)} idle=${idlePromptShown(pane)} active=${paneActiveWork(pane)} blocking=${paneBlockingPrompt(pane)} composer=${JSON.stringify(readComposer(pane, { x: meta.cursorX, y: meta.cursorY } as never))?.slice(0, 160)}`,
    );
    if (w === 100 && typed === '')
      console.log(
        pane
          .split('\n')
          .map((l, i) => `${String(i).padStart(2)}|${l}`)
          .filter(l => !/^\s*\d+\|$/.test(l))
          .join('\n'),
      );
  }
  tmux('kill-server');
}
