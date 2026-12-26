import { mkdtempSync } from 'node:fs';
import { readComposer, composerInput } from './packages/plugins/terminals/daemon/lib/tmux/composer-screen.ts';
import { composerState } from './packages/plugins/terminals/daemon/lib/tmux/delivery.ts';
const d = mkdtempSync('/tmp/lori-pane-'); const S = `lori-${process.pid}`;
const t = (...a: string[]) => { const r = Bun.spawnSync(['tmux', '-u', '-L', S, ...a]); return r.stdout.toString(); };
const look = (name: string) => {
  const screen = t('capture-pane', '-p', '-t', 'x'); const cur = t('display', '-p', '-t', 'x', '#{cursor_x}|#{cursor_y}').trim().split('|').map(Number);
  console.log(`PANE|${name}|cursor ${cur}`); for (const l of screen.trimEnd().split('\n').slice(-12)) console.log(`PANE|  ${l.slice(0, 150)}`);
  const cursor = { x: cur[0], y: cur[1], cursorX: cur[0], cursorY: cur[1], cursorColumn: cur[0], cursorRow: cur[1] } as never;
  console.log('PANE|composer', JSON.stringify(readComposer(screen, cursor)), JSON.stringify(composerInput(readComposer(screen, cursor))));
  try { console.log('PANE|state', JSON.stringify(composerState({ visible: screen, screen, frame: screen, cursor, ...(cursor as object) } as never))); } catch (e) { console.log('PANE|state', String(e)); }
};
t('-f', '/dev/null', 'new-session', '-d', '-s', 'x', '-x', '200', '-y', '50', `CLAUDE_CONFIG_DIR=${d} sh packages/app/tests/realworld/bad-network/fake-claude.sh --session-id s1`);
await Bun.sleep(700); look('ready');
t('send-keys', '-t', 'x', '-l', 'WALK-BUSY please look'); await Bun.sleep(200); t('send-keys', '-t', 'x', 'Enter'); await Bun.sleep(700); look('busy');
t('send-keys', '-t', 'x', 'Escape'); await Bun.sleep(700); look('escaped');
t('send-keys', '-t', 'x', '-l', 'Read the queued message file at /tmp/x.md completely now, then follow every instruction inside it.'); await Bun.sleep(300); look('typed');
t('send-keys', '-t', 'x', 'C-x', 'C-s'); await Bun.sleep(700); look('sent');
console.log('PANE|rows ' + Bun.spawnSync(['sh', '-c', `cat ${d}/projects/*/s1.jsonl`]).stdout.toString().slice(0, 900).replaceAll('\n', ' ## '));
t('kill-session', '-t', 'x');
