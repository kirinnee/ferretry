/**
 * The pinned Codex, a person's INTERACTIVE shell file that puts another `fy` first, and the PATH pin (`lib/pane-path.ts`).
 *
 * Codex sources a snapshot of that file before a login command, so without the pin the ferret's `fy` is the other one. With the
 * pin: the pane's `fy` is found, a key the interactive file exports still arrives, and the names Codex itself keeps in a folder
 * of its own (`apply_patch`, `codex-linux-sandbox`) are still found AND still work. A later Codex that renames or moves any of
 * them, or stops replaying `shell_environment_policy.set` after the snapshot, turns this red. No login, a loopback model that
 * asks for the commands one by one.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CODEX_ARG0_NAMES, panePathLaunchPrefix } from '../../daemon/lib/pane-path.ts';
import { binary, skipSit } from '../support/sit-binary.ts';

const COMMANDS = [
  // The programs by name, without a login word: Codex's default is a login shell, which sources the snapshot.
  'echo "fy=$(fy) key=${FAKE_PERSON_KEY:+set}"',
  'for n in apply_patch applypatch codex-linux-sandbox rg; do printf "%s=%s " "$n" "$(command -v $n || echo MISSING)"; done; echo',
  "printf 'a\\n' > pt.txt; apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: pt.txt\n@@\n-a\n+b\n*** End Patch\nEOF\ncat pt.txt",
  // What Codex itself keeps in its own arg0 folder, next to the first of its names (only the plain run reads it as Codex made it).
  'ls "$(dirname "$(command -v apply_patch)")"',
];

describe.skipIf(skipSit)('the ferret PATH pin on the pinned Codex, over a snapshot with another fy first', () => {
  let root: string;
  const outputs: Record<string, string[]> = {};

  /** A loopback Responses endpoint that asks for COMMANDS one after the other, then says one word. */
  const model = (collected: string[]) =>
    Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        if (request.method === 'GET') return Response.json({});
        const body = (await request.json()) as { input?: { type?: string; output?: unknown }[] };
        const done = (body.input ?? []).filter(item => item.type === 'function_call_output');
        collected.length = 0;
        for (const item of done)
          collected.push(
            String(item.output)
              .replace(/^[\s\S]*?Output:\n?/u, '')
              .trim(),
          );
        const response = { id: `r${done.length}`, object: 'response', created_at: 1, model: 'fake-model' };
        const next = COMMANDS[done.length];
        const item =
          next === undefined
            ? {
                type: 'message',
                id: 'm',
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: 'done', annotations: [] }],
              }
            : {
                type: 'function_call',
                id: `fc${done.length}`,
                call_id: `c${done.length}`,
                name: 'exec_command',
                arguments: JSON.stringify({ cmd: next, workdir: join(root, 'work') }),
                status: 'completed',
              };
        const events = [
          { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
          { type: 'response.output_item.done', output_index: 0, item },
          {
            type: 'response.completed',
            response: {
              ...response,
              status: 'completed',
              output: [item],
              usage: { input_tokens: 5, output_tokens: 1, total_tokens: 6 },
            },
          },
        ];
        return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });

  const runCodex = async (name: 'plain' | 'pinned' | 'bare'): Promise<void> => {
    const home = join(root, name);
    const codexHome = join(home, 'codex-home');
    mkdirSync(join(home, 'work'), { recursive: true });
    mkdirSync(codexHome, { recursive: true });
    const own = join(home, 'ownbin');
    const other = join(home, 'otherbin');
    mkdirSync(own);
    mkdirSync(other);
    writeFileSync(join(own, 'fy'), '#!/bin/sh\necho OWN\n', { mode: 0o755 });
    writeFileSync(join(other, 'fy'), '#!/bin/sh\necho OTHER\n', { mode: 0o755 });
    chmodSync(join(own, 'fy'), 0o755);
    chmodSync(join(other, 'fy'), 0o755);
    // The person's interactive file, for whichever shell the account has (Codex reads the passwd entry, not $SHELL).
    const interactive = `export PATH="${other}:$PATH"\nexport FAKE_PERSON_KEY=made-up\n`;
    for (const file of ['.zshrc', '.bashrc']) writeFileSync(join(home, file), interactive);
    for (const file of ['.profile', '.bash_profile', '.zprofile'])
      writeFileSync(join(home, file), '[ -n "$BASH_VERSION" ] && [ -f ~/.bashrc ] && . ~/.bashrc\n');
    const collected: string[] = [];
    const server = model(collected);
    writeFileSync(
      join(codexHome, 'config.toml'),
      `model = "fake-model"\nmodel_provider = "fake"\ncheck_for_update_on_startup = false\n[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${server.port}/v1"\nenv_key = "FAKE_KEY"\nwire_api = "responses"\n[analytics]\nenabled = false\n[features]\nplugins = false\napps = false\nresponses_websockets = false\nresponses_websockets_v2 = false\n`,
    );
    const words = [
      ...(name === 'pinned' ? panePathLaunchPrefix(codexHome, binary as string) : []),
      binary as string,
      'exec',
      // `bare`: the same PATH pin without the folder of links, which is why the folder exists.
      ...(name === 'bare' ? ['-c', `shell_environment_policy.set.PATH='${own}:/usr/bin:/bin'`] : []),
      '--skip-git-repo-check',
      '-s',
      'danger-full-access',
      'go',
    ];
    const child = Bun.spawn(words, {
      cwd: join(home, 'work'),
      env: {
        HOME: home,
        CODEX_HOME: codexHome,
        FAKE_KEY: 'x',
        OTEL_SDK_DISABLED: 'true',
        PATH: `${own}:/usr/bin:/bin`,
        ...(process.env.TMPDIR === undefined ? {} : { TMPDIR: process.env.TMPDIR }),
      },
      stdout: 'ignore',
      stderr: 'ignore',
      timeout: 120_000,
    });
    await child.exited;
    server.stop(true);
    outputs[name] = [...collected];
    if (name === 'pinned') outputs['file'] = [readFileSync(join(home, 'work', 'pt.txt'), 'utf8').trim()];
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'fy-pane-path-sit-'));
    await runCodex('plain');
    await runCodex('pinned');
    await runCodex('bare');
  }, 300_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test('red without the pin: the snapshot puts the other fy first (and the key arrives)', () => {
    expect(outputs.plain?.[0]).toBe('fy=OTHER key=set');
  });

  test("with the pin: the pane's fy is found, and the person's key still arrives", () => {
    expect(outputs.pinned?.[0]).toBe('fy=OWN key=set');
  });

  test("with the pin: Codex's own names are still found, and a typed apply_patch still changes the file", () => {
    const names = outputs.pinned?.[1] ?? '';
    for (const name of ['apply_patch', 'applypatch', 'codex-linux-sandbox', 'rg'])
      expect(names).not.toContain(`${name}=MISSING`);
    expect(outputs.pinned?.[2]).toContain('b');
    expect(outputs.file).toEqual(['b']);
  });

  test("Codex's own arg0 folder holds exactly the names Ferretry links: a name renamed or added turns this red", () => {
    const names = (outputs.plain?.[3] ?? '')
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .toSorted();
    expect(names).toEqual([...CODEX_ARG0_NAMES].toSorted());
  });

  test('without the folder of links a pinned PATH loses the names (why the folder exists)', () => {
    const line = outputs.bare?.[1] ?? '';
    expect(line).toContain('apply_patch=MISSING');
    expect(line).toContain('codex-linux-sandbox=MISSING');
  });
});
