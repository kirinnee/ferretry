/**
 * The pinned Codex, a person's INTERACTIVE shell file that puts another `fy` first, and the PATH pin (`lib/pane-path.ts`).
 *
 * Codex sources a snapshot of that file before a login command, so without the pin the ferret's `fy` is the other one. With the
 * pin: the pane's `fy` is found, a key the interactive file exports still arrives, and a typed `apply_patch` still changes a
 * file, by an argument and by a heredoc, whether the program the launch starts is Codex itself, a nix-like wrapper script or an
 * npm-like one. The shims call Codex's hidden `--codex-run-as-apply-patch` argument, so a later Codex that drops it, or renames
 * or adds a name in its own arg0 folder, turns this red. No login, a loopback model that asks for the commands one by one.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  APPLY_PATCH_SHIMS,
  CODEX_ARG0_NAMES,
  applyPatchShim,
  panePathFolder,
  panePathLaunchPrefix,
} from '../../daemon/lib/pane-path.ts';
import { binary, skipSit } from '../support/sit-binary.ts';

const PATCH_ARG =
  'apply_patch "$(printf \'*** Begin Patch\\n*** Update File: pt.txt\\n@@\\n-b\\n+c\\n*** End Patch\\n\')"; cat pt.txt';
const COMMANDS = [
  // The programs by name, without a login word: Codex's default is a login shell, which sources the snapshot.
  'echo "fy=$(fy) key=${FAKE_PERSON_KEY:+set}"',
  'for n in apply_patch applypatch; do printf "%s=%s " "$n" "$(command -v $n || echo MISSING)"; done; echo',
  // By a heredoc, then by an argument, then a patch that is nothing (Codex's own refusal comes back, with a non-zero exit).
  "printf 'a\\n' > pt.txt; apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: pt.txt\n@@\n-a\n+b\n*** End Patch\nEOF\ncat pt.txt",
  PATCH_ARG,
  'apply_patch nonsense; echo "rc=$?"',
  // What Codex itself keeps in its own arg0 folder, next to the first of its names (only the plain run reads it as Codex made it).
  'own=$(command -v apply_patch) && ls "$(dirname "$own")" || echo "Codex made no folder of its own names"',
];

type Mode = 'plain' | 'pinned' | 'pinned-nix' | 'pinned-npm' | 'bare';

describe.skipIf(skipSit)('the ferret PATH pin on the pinned Codex, over a snapshot with another fy first', () => {
  let root: string;
  const outputs: Partial<Record<Mode, string[]>> = {};
  const files: Partial<Record<Mode, string>> = {};

  /** A loopback Responses endpoint that asks for COMMANDS one after the other, then says one word. */
  const model = (collected: string[], work: string) =>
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
                arguments: JSON.stringify({ cmd: next, workdir: work }),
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

  const runCodex = async (name: Mode): Promise<void> => {
    const home = join(root, name);
    const codexHome = join(home, 'codex-home');
    mkdirSync(join(home, 'work'), { recursive: true });
    mkdirSync(codexHome, { recursive: true });
    const temp = join(home, 'tmp');
    mkdirSync(temp);
    const own = join(home, 'ownbin');
    const other = join(home, 'otherbin');
    mkdirSync(own);
    mkdirSync(other);
    writeFileSync(join(own, 'fy'), '#!/bin/sh\necho OWN\n', { mode: 0o755 });
    writeFileSync(join(other, 'fy'), '#!/bin/sh\necho OTHER\n', { mode: 0o755 });
    // The person's interactive file, for whichever shell the account has (Codex reads the passwd entry, not $SHELL).
    const interactive = `export PATH="${other}:$PATH"\nexport FAKE_PERSON_KEY=made-up\n`;
    for (const file of ['.zshrc', '.bashrc']) writeFileSync(join(home, file), interactive);
    for (const file of ['.profile', '.bash_profile', '.zprofile'])
      writeFileSync(join(home, file), '[ -n "$BASH_VERSION" ] && [ -f ~/.bashrc ] && . ~/.bashrc\n');
    // The program the launch starts: Codex itself, or a script that execs it (the shape of a nix wrapper or an npm launcher).
    let program = binary as string;
    if (name === 'pinned-nix' || name === 'pinned-npm') {
      program = join(home, 'codex-wrapper');
      const head =
        name === 'pinned-nix'
          ? '#!/bin/sh -e\nexport SOME_WRAPPER_VAR=1'
          : "#!/usr/bin/env sh\n# the launcher's own checks";
      writeFileSync(program, `${head}\nexec '${binary}' "$@"\n`, { mode: 0o755 });
    }
    if (name.startsWith('pinned')) {
      // What the launch writes into the ferret's home (the daemon does it; here the same text is put in the same folder).
      const folder = panePathFolder(codexHome);
      mkdirSync(folder, { recursive: true });
      for (const shim of APPLY_PATCH_SHIMS) {
        writeFileSync(join(folder, shim), applyPatchShim(program));
        chmodSync(join(folder, shim), 0o755);
      }
    }
    const collected: string[] = [];
    const server = model(collected, join(home, 'work'));
    writeFileSync(
      join(codexHome, 'config.toml'),
      `model = "fake-model"\nmodel_provider = "fake"\ncheck_for_update_on_startup = false\n[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${server.port}/v1"\nenv_key = "FAKE_KEY"\nwire_api = "responses"\n[analytics]\nenabled = false\n[features]\nplugins = false\napps = false\nresponses_websockets = false\nresponses_websockets_v2 = false\n`,
    );
    const words = [
      ...(name.startsWith('pinned') ? panePathLaunchPrefix(codexHome) : []),
      program,
      'exec',
      '--skip-git-repo-check',
      '-s',
      'danger-full-access',
      // `bare`: the same PATH pin without the folder of shims, which is why the folder exists.
      ...(name === 'bare' ? ['-c', `shell_environment_policy.set.PATH='${own}:/usr/bin:/bin'`] : []),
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
        // Codex refuses to make its own alias folder in a CODEX_HOME that lies under the temp folder, and a CI run (scripts/test/swept.sh)
        // has its home there. So this Codex gets a temp folder beside its home, never above it.
        TMPDIR: temp,
      },
      stdout: 'ignore',
      stderr: 'pipe',
      timeout: 120_000,
    });
    const stderr = await new Response(child.stderr).text();
    await child.exited;
    server.stop(true);
    outputs[name] = [...collected];
    if (collected.length === 0) throw new Error(`Codex asked nothing in the ${name} run: ${stderr.slice(-600)}`);
    if (name.startsWith('pinned')) files[name] = readFileSync(join(home, 'work', 'pt.txt'), 'utf8').trim();
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'fy-pane-path-sit-'));
    for (const mode of ['plain', 'pinned', 'pinned-nix', 'pinned-npm', 'bare'] as const) await runCodex(mode);
  }, 600_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test('red without the pin: the snapshot puts the other fy first (and the key arrives)', () => {
    expect(outputs.plain?.[0]).toBe('fy=OTHER key=set');
  });

  for (const mode of ['pinned', 'pinned-nix', 'pinned-npm'] as const) {
    describe(`with the pin, the program being ${mode === 'pinned' ? 'Codex itself' : mode === 'pinned-nix' ? 'a nix-like script' : 'an npm-like script'}`, () => {
      test("the pane's fy is found, and the person's key still arrives", () => {
        expect(outputs[mode]?.[0]).toBe('fy=OWN key=set');
      });

      test('a typed apply_patch is found and changes the file: by a heredoc, then by an argument', () => {
        for (const name of APPLY_PATCH_SHIMS) expect(outputs[mode]?.[1]).not.toContain(`${name}=MISSING`);
        expect(outputs[mode]?.[2]).toContain('b');
        expect(outputs[mode]?.[3]).toContain('c');
        expect(files[mode]).toBe('c');
      });

      test("a patch that is nothing comes back as Codex's own refusal, with a non-zero exit", () => {
        const refusal = outputs[mode]?.[4] ?? '';
        expect(refusal).toMatch(/rc=[1-9]/u);
        expect(refusal.length).toBeGreaterThan('rc=1'.length);
      });
    });
  }

  test("Codex's own arg0 folder holds exactly the three names Ferretry knows: a name renamed or added turns this red", () => {
    const names = (outputs.plain?.[5] ?? '')
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .toSorted();
    expect(names).toEqual([...CODEX_ARG0_NAMES].toSorted());
  });

  test('without the folder of shims a pinned PATH loses the names (why the folder exists)', () => {
    expect(outputs.bare?.[1]).toContain('apply_patch=MISSING');
  });
});
