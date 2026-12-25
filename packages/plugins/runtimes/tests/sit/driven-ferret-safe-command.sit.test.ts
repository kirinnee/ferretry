import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(300_000);

/**
 * A SAFE COMMAND QUESTION IN A FERRET THE OWNER DRIVES (SIT). A real `fyd` on an empty home with the Warden on, a real private
 * tmux, and a stand-in `claude` that does what Claude does before it asks: it writes its unanswered `Bash(git status)` call into
 * its transcript, then draws the permission question (the repository's own capture of Claude 2.1.337's, made-up words only) and
 * waits for ONE key. Nobody looks at the ferret: no terminal, no Console, no browser page, nobody typing. The Warden must answer
 * that question with ONE Yes (the owner's rule of 24 Dec 2026: everything but "idle" also runs for a driven ferret).
 *
 * It is the row that proves the rule is not a paper one: if the screen proof read `unknown` or `held` in the real daemon, or the
 * question could not be read from the transcript, no key would ever be pressed. On red it prints the five facts the proof read
 * (`fleet.warden_screen_read`) and every Warden line about the dialog, so the unread fact is named.
 */
const ROOT = path.resolve(import.meta.dir, '../../../../..');
const FRAME = path.join(
  ROOT,
  'packages/plugins/claude-code/tests/fixtures/permission-prompts/claude-2.1.337-bash-git-status.txt',
);

let daemon: FreshDaemon;
let answers = '';

const ok = async (method: string, route: string, body?: unknown, requestId?: string) => {
  const answer = await daemon.call(method, route, body, requestId);
  expect(answer.status, `${method} ${route} ${answer.text}\n${daemon.logs().slice(-3000)}`).toBeLessThan(300);
  return answer.json;
};

const confirmHeld = async (prefix: string): Promise<void> => {
  const until = Date.now() + 20_000;
  for (;;) {
    const status = await daemon.call('GET', '/v1/config/status');
    const held = ((status.json?.pending ?? []) as { path: string; etag: string }[]).filter(item =>
      item.path.startsWith(prefix),
    );
    for (const item of held)
      expect((await daemon.call('POST', '/v1/config/confirm', { path: item.path, etag: item.etag })).status).toBe(200);
    if (held.length > 0 || Date.now() > until) return;
    await Bun.sleep(300);
  }
};

const apply = async (change: unknown): Promise<void> => {
  const staged = await daemon.call('POST', '/v1/runtimes/proposals', { change });
  expect(staged.status, `${staged.text}\n${daemon.logs().slice(-3000)}`).toBe(200);
  const applied = await daemon.call('POST', `/v1/runtimes/proposals/${staged.json.id as string}/apply`, {});
  expect(applied.status, applied.text).toBe(200);
};

/** The daemon's own log lines (`<home>/logs/fyd.log`) that hold `word`. */
const logged = async (word: string): Promise<string[]> =>
  (await readFile(path.join(daemon.home, 'logs/fyd.log'), 'utf8').catch(() => ''))
    .split('\n')
    .filter(line => line.includes(word));

beforeAll(async () => {
  daemon = await startFreshDaemon({
    signedInToClaude: true,
    seed: async where => {
      answers = path.join(where.root, 'answers');
      await mkdir(answers, { recursive: true });
      const real = path.join(where.bin, 'claude-real');
      await Bun.write(real, Bun.file(path.join(where.bin, 'claude')));
      await chmod(real, 0o755);
      await writeFile(
        path.join(where.bin, 'claude'),
        `#!/bin/sh
case "\${1:-}" in --version | -v | auth) exec ${real} "$@" ;; esac
sid=""; prev=""
for a in "$@"; do { [ "$prev" = "--session-id" ] || [ "$prev" = "--resume" ]; } && sid="$a"; prev="$a"; done
[ -n "$sid" ] || sid="$(cat /proc/sys/kernel/random/uuid)"
config="\${CLAUDE_CONFIG_DIR:-\${HOME}/.claude}"
project="$(pwd | sed 's/[^A-Za-z0-9]/-/g')"
dir="\${config}/projects/\${project}"
mkdir -p "$dir"
transcript="$dir/$sid.jsonl"
printf 'Fake Claude ready\\n> '
IFS= read -r line
at="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
printf '{"type":"user","uuid":"u1-%s","parentUuid":null,"sessionId":"%s","timestamp":"%s","message":{"role":"user","content":[{"type":"text","text":"run git status"}]}}\\n' "$sid" "$sid" "$at" >>"$transcript"
# The reader proves a call is the newest only when an EARLIER model message (another message id) stands before it in the tail.
printf '{"type":"assistant","uuid":"a0-%s","parentUuid":"u1-%s","sessionId":"%s","timestamp":"%s","message":{"id":"msg_00EARLIER","role":"assistant","content":[{"type":"text","text":"Looking."}]}}\\n' "$sid" "$sid" "$sid" "$at" >>"$transcript"
printf '{"type":"assistant","uuid":"a1-%s","parentUuid":"a0-%s","sessionId":"%s","timestamp":"%s","message":{"id":"msg_01MADEUP","role":"assistant","content":[{"type":"tool_use","id":"toolu_01MADEUP","name":"Bash","input":{"command":"git status"}}]}}\\n' "$sid" "$sid" "$sid" "$at" >>"$transcript"
cat ${FRAME}
stty raw -echo 2>/dev/null
key="$(dd bs=1 count=1 2>/dev/null | od -An -c | tr -d ' ')"
stty sane 2>/dev/null
printf '%s' "$key" >${answers}/"$sid"
printf '\\nran\\n> '
exec sleep 600
`,
        { mode: 0o755 },
      );
    },
  });
  await mkdir(path.join(daemon.home, 'config'), { recursive: true });
  await writeFile(path.join(daemon.home, 'config/limits.yaml'), 'enabled: false\n');
  await confirmHeld('limits');
  await writeFile(path.join(daemon.home, 'config/warden.yaml'), 'enabled: true\n');
  await confirmHeld('warden');
  await apply({ kind: 'setup.import', include: ['claude-code'] });
});

afterAll(async () => {
  await daemon?.stop();
});

/** Starts one ferret of the mode, sends it its task, and waits for the ONE key its stand-in records (or the deadline). */
async function tryMode(mode: 'interactive' | 'auto'): Promise<{ readonly pressed: string[]; readonly saying: string }> {
  const before = new Set(await readdir(answers));
  const task = 'run git status';
  const started = await daemon.call('POST', '/v1/ferrets', {
    folder: daemon.project,
    harness: 'claude-code',
    mode,
    runtime: 'claude-starter',
    ...(mode === 'auto' ? { prompt: task } : {}),
  });
  expect(started.status, `${started.text}\n${daemon.logs().slice(-1500)}`).toBe(201);
  if (mode === 'interactive') {
    const sendId = crypto.randomUUID();
    await ok('POST', `/v1/ferrets/${started.json.id as string}/send`, { message: task, sendId }, sendId);
  }
  const until = Date.now() + 150_000;
  let fresh: string[] = [];
  while (Date.now() < until && fresh.length === 0) {
    fresh = (await readdir(answers)).filter(name => !before.has(name));
    if (fresh.length === 0) await Bun.sleep(500);
  }
  const pressed = await Promise.all(fresh.map(async name => await readFile(path.join(answers, name), 'utf8')));
  // On red, the facts and the Warden's own lines say which fact (or which reason) stopped the key.
  const saying = [
    ...(await logged('warden_screen_read')),
    ...(await logged('warden_command_left')),
    ...(await logged('warden_dialog')),
    ...(await logged('warden_driven')),
    ...(await logged('warden_command')),
  ].join('\n');
  return { pressed, saying };
}

describe('a safe command question (SIT)', () => {
  it('CONTROL: in an AUTO ferret the same stand-in and frame get ONE Yes (no Yes here = the stand-in is wrong, not the program)', async () => {
    // Act
    const { pressed, saying } = await tryMode('auto');

    // Assert
    expect(pressed.length, `no key was pressed in the AUTO ferret.\n${saying}\n${daemon.logs().slice(-2000)}`).toBe(1);
    expect(['1', '\\r']).toContain(pressed[0] ?? '');
  });

  it('a ferret the owner drives gets ONE Yes while nobody looks, and the journal names the five facts the screen proof read', async () => {
    // Act
    const { pressed, saying } = await tryMode('interactive');

    // Assert
    expect(pressed.length, `no key was pressed in the driven ferret.\n${saying}\n${daemon.logs().slice(-2000)}`).toBe(
      1,
    );
    expect(['1', '\\r'], `the key was ${pressed[0]}`).toContain(pressed[0] ?? '');
    const facts = await logged('warden_screen_read');
    expect(facts.length, 'the screen proof said nothing').toBeGreaterThan(0);
    expect(
      facts.some(line => line.includes('"unread":"none"') || line.includes('"unread":""')),
      facts.join('\n'),
    ).toBe(true);
  });
});
