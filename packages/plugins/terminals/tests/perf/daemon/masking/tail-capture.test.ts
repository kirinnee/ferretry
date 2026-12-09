import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * CORE-4c-1: a capture that shows only the tail of the scrollback asks tmux for that tail (`capture-pane -S -<n>`), not
 * the whole history. This is measured against a REAL tmux on a private socket (never the owner's): a pane holding 5,000
 * lines of scrollback is read whole and by its tail, and the tail is exactly the last lines of the whole.
 */
const dir = mkdtempSync(join(tmpdir(), 'fy-tail-capture-'));
const socket = join(dir, 'tmux.sock');
const config = join(dir, 'tmux.conf');
writeFileSync(config, 'set -g history-limit 5000\n');
const tmux = (...argv: string[]) => Bun.spawnSync(['tmux', '-f', config, '-S', socket, ...argv]);

afterAll(() => {
  tmux('kill-server');
  rmSync(dir, { recursive: true, force: true });
});

describe('a tail capture reads the tail of a 5,000-line scrollback, not the whole', () => {
  it('reads far fewer bytes, and exactly the last lines of the whole capture (M)', async () => {
    const made = tmux(
      'new-session',
      '-d',
      '-s',
      'tail',
      '-x',
      '200',
      '-y',
      '40',
      `seq 1 5040 | awk '{ printf "scrollback line %05d %s\\n", $1, "............................................................" }'; sleep 120`,
    );
    expect(made.exitCode).toBe(0);
    // Wait until the last line is on the pane.
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const screen = tmux('capture-pane', '-p', '-t', 'tail').stdout.toString();
      if (screen.includes('line 05040')) break;
      await Bun.sleep(50);
    }
    const whole = tmux('capture-pane', '-p', '-S', '-', '-t', 'tail').stdout.toString();
    const tail = tmux('capture-pane', '-p', '-S', '-2500', '-t', 'tail').stdout.toString();
    const wholeLines = whole.split('\n');
    const tailLines = tail.split('\n');
    console.log(
      `5,000-line pane: whole ${whole.length} bytes (${wholeLines.length} lines); tail -S -2500 ${tail.length} bytes (${tailLines.length} lines)`,
    );
    expect(wholeLines.length).toBeGreaterThan(4_000);
    expect(tailLines.length).toBeLessThan(2_600);
    expect(tail.length).toBeLessThan(whole.length * 0.7);
    expect(whole.endsWith(tail)).toBe(true);
  }, 30_000);
});
