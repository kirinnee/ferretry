/**
 * TEST-ONLY stand-in for the `claude` TUI that takes a PASTE the way the real one does (kaiya, Dec 26). Never a real account, no network.
 * It asks for bracketed paste (ESC[?2004h), draws "> " as its prompt, takes text between ESC[200~ and ESC[201~ as ONE piece (line breaks kept;
 * tmux sends CR for each, made a line feed), draws a multi-line paste as "[Pasted text #N +M lines]" like Claude, and writes the box as ONE
 * transcript row with ONE text when Enter (CR) or Ctrl+X Ctrl+S arrives. A message holding HOLD-BUSY keeps it busy (no prompt) for 50 s.
 */
import { appendFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--version') || args.includes('-v')) {
  console.log('2.1.0 (Claude Code)');
  process.exit(0);
}
let sid = '';
for (let i = 0; i < args.length; i += 1) if (args[i] === '--session-id' || args[i] === '--resume') sid = args[i + 1] ?? '';
if (sid === '') sid = crypto.randomUUID();
const config = process.env.CLAUDE_CONFIG_DIR ?? `${process.env.HOME ?? ''}/.claude`;
const dir = join(config, 'projects', process.cwd().replaceAll(/[^A-Za-z0-9]/gu, '-'));
mkdirSync(dir, { recursive: true });
const transcript = join(dir, `${sid}.jsonl`);

const out = (s: string): void => void process.stdout.write(s);
let box = '';
let pasteNo = 0;
let pasted = 0; // line breaks pasted into the box (0: typed or a one-line paste)
let label = '';
let inPaste = false;
let buf = '';
let n = 0;
let busyUntil = 0;

const draw = (): void => out(`\r\x1b[K> ${label !== '' ? label : box.replaceAll('\n', ' ')}`);
const submit = (): void => {
  const text = box;
  box = '';
  label = '';
  pasted = 0;
  if (text.trim() === '') {
    draw();
    return;
  }
  n += 1;
  const row = { type: 'user', uuid: `fu${String(n)}-${sid}`, parentUuid: null, sessionId: sid, timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'text', text }] } };
  appendFileSync(transcript, `${JSON.stringify(row)}\n`);
  out('\nworking\n');
  if (text.includes('HOLD-BUSY')) {
    busyUntil = Date.now() + 50_000;
    setTimeout(() => { busyUntil = 0; out('> '); }, 50_000);
  } else out('> ');
};

const feed = (): void => {
  for (;;) {
    if (buf.startsWith('\x1b[200~')) { buf = buf.slice(6); inPaste = true; pasteNo += 1; continue; }
    if (buf.startsWith('\x1b[201~')) {
      buf = buf.slice(6);
      inPaste = false;
      pasted = (box.match(/\n/gu) ?? []).length;
      label = pasted > 0 ? `[Pasted text #${String(pasteNo)} +${String(pasted)} lines]` : '';
      draw();
      continue;
    }
    if (buf === '') return;
    const c = buf[0] as string;
    if (c === '\x1b') {
      // a partial bracket start waits for the rest; any other escape sequence is skipped
      if (buf.length < 6 && '\x1b[200~'.startsWith(buf)) return;
      if (buf.length < 6 && '\x1b[201~'.startsWith(buf)) return;
      const m = /^\x1b\[[0-9;?]*[ -/]*[@-~]/u.exec(buf);
      buf = m === null ? buf.slice(1) : buf.slice(m[0].length);
      continue;
    }
    if (c === '\x18') {
      if (buf.length < 2) return;
      if (buf[1] === '\x13') { buf = buf.slice(2); submit(); continue; }
      buf = buf.slice(1);
      continue;
    }
    buf = buf.slice(1);
    if (inPaste) { box += c === '\r' ? '\n' : c; continue; }
    if (c === '\r' || c === '\n') { submit(); continue; }
    if (c === '\x7f' || c === '\b') { box = box.slice(0, -1); label = ''; draw(); continue; }
    if (c >= ' ') { box += c; draw(); }
  }
};

// A permission question DRAWN on the screen (lori's walk-ask / walk-free files, written INTO by the test; nothing runs, no hook is called).
setInterval(() => {
  const ask = join(dir, 'walk-ask');
  const free = join(dir, 'walk-free');
  if (existsSync(ask) && statSync(ask).size > 0) {
    writeFileSync(ask, '');
    out('\x1b[2J\x1b[H\u23fa Bash(rm -rf build)\n\n Do you want to proceed?\n \u276f 1. Yes\n   2. Yes, and don\u2019t ask again for rm commands\n   3. No, and tell Claude what to do differently (esc)\n');
  }
  if (existsSync(free) && statSync(free).size > 0) {
    writeFileSync(free, '');
    out('\x1b[2J\x1b[Hdone\n> ');
  }
}, 200);
out('Fake Claude ready\n\x1b[?2004h> ');
process.stdin.setRawMode?.(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk: string) => { buf += chunk; feed(); });
process.stdin.on('end', () => process.exit(0));
process.stdin.resume();
void busyUntil;
