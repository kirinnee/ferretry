/**
 * The pinned Codex with Ferretry's own shell start files (`lib/start-files.ts`), a person's start file that puts ANOTHER `fy` and
 * `pkill` first, and a loopback model that asks for the commands one by one. Four kinds of command: the first, the second, one in
 * ANOTHER folder than the session's (Codex then uses no snapshot at all) and one with `login: false`. Our folder must be first in all
 * of them, everything but PATH must equal plain Codex, and a typed `apply_patch` must still work (Codex puts its own alias folder on
 * the PATH, which a replaced PATH used to hide).
 *
 * THE RENAME GUARD: Codex starts a command twice when it holds a shell snapshot, an outer shell that reads the snapshot and an inner
 * one that runs the command, and the files tell the outer one by its text, which begins `__CODEX_SNAPSHOT_`. If a later Codex renames
 * it, or makes `shell_snapshot_v2` the default (it reads no start files at all), the second-command row turns red here.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { START_FILE_NAMES, startFilePrefix, startFiles, startFilesFolder } from '../../daemon/lib/start-files.ts';
import { binary, skipSit } from '../support/sit-binary.ts';

const SEE =
  'echo "fy=$(command -v fy) pkill=$(command -v pkill) key=${FAKE_PERSON_KEY:+set} names=$(env | grep -c \'^\\(ZDOTDIR\\|BASH_ENV\\|FY_USER_\\|FY_START\\)\')"';
const PATCH_ARG =
  'apply_patch "$(printf \'*** Begin Patch\\n*** Update File: pt.txt\\n@@\\n-b\\n+c\\n*** End Patch\\n\')"; cat pt.txt';

type Mode = 'plain' | 'bash' | 'bash-profile' | 'zsh-zshenv' | 'zsh-zprofile';
interface Call {
  readonly cmd: string;
  readonly other?: boolean;
  readonly login?: false;
  readonly shell?: 'zsh';
}
const zsh = Bun.which('zsh');
const CALLS = (mode: Mode): readonly Call[] => {
  const shell = mode.startsWith('zsh') ? ({ shell: 'zsh' } as const) : {};
  return [
    { cmd: SEE, ...shell }, // 0 the first
    { cmd: SEE, ...shell }, // 1 the second
    { cmd: SEE, other: true, ...shell }, // 2 in another folder
    { cmd: SEE, login: false, ...shell }, // 3 login: false
    { cmd: "env | sort | grep -v '^\\(_\\|PWD\\|OLDPWD\\|SHLVL\\|PATH\\)='", ...shell }, // 4 everything else, for the comparison with plain
    // The three old apply_patch rows: by a heredoc, by an argument, and a patch that is nothing (Codex's own refusal comes back).
    {
      cmd: "printf 'a\\n' > pt.txt; apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: pt.txt\n@@\n-a\n+b\n*** End Patch\nEOF\ncat pt.txt",
      ...shell,
    },
    { cmd: PATCH_ARG, ...shell },
    { cmd: 'apply_patch nonsense; echo "rc=$?"', ...shell },
  ];
};

describe.skipIf(skipSit)('Ferretry’s own shell start files on the pinned Codex', () => {
  let root: string;
  const outputs: Partial<Record<Mode, string[]>> = {};
  const plain: Partial<Record<Mode, string[]>> = {};
  const patched: Partial<Record<Mode, string>> = {};

  /** A loopback Responses endpoint that asks for the calls one after the other, then says one word. */
  const model = (collected: string[], calls: readonly Call[], work: string, elsewhere: string) =>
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
        const next = calls[done.length];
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
                arguments: JSON.stringify({
                  cmd: next.cmd,
                  workdir: next.other === true ? elsewhere : work,
                  ...(next.login === false ? { login: false } : {}),
                  ...(next.shell === 'zsh' && zsh !== null ? { shell: zsh } : {}),
                }),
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

  const runCodex = async (mode: Mode, ours: boolean): Promise<void> => {
    const home = join(root, `${mode}-${ours ? 'ours' : 'plain'}`);
    const codexHome = join(home, 'codex-home');
    const work = join(home, 'work');
    const elsewhere = join(home, 'elsewhere');
    for (const dir of [work, elsewhere, codexHome, join(home, 'tmp'), join(home, 'ownbin'), join(home, 'otherbin')])
      mkdirSync(dir, { recursive: true });
    const own = join(home, 'ownbin');
    const other = join(home, 'otherbin');
    for (const name of ['fy', 'pkill']) {
      writeFileSync(join(own, name), '#!/bin/sh\necho OWN\n', { mode: 0o755 });
      writeFileSync(join(other, name), '#!/bin/sh\necho OTHER\n', { mode: 0o755 });
    }
    // The person's files: exports + another fy and pkill first. `bash-profile`: the profile builds PATH from nothing.
    const exports = `export PATH="${other}:$PATH"\nexport FAKE_PERSON_KEY=made-up\n`;
    if (mode === 'bash-profile') {
      writeFileSync(
        join(home, '.bash_profile'),
        `export PATH="${other}:/usr/bin:/bin"\nexport FAKE_PERSON_KEY=made-up\n`,
      );
    } else if (mode === 'zsh-zshenv') {
      writeFileSync(join(home, '.zshenv'), exports);
    } else if (mode === 'zsh-zprofile') {
      writeFileSync(join(home, '.zprofile'), exports);
    } else {
      writeFileSync(join(home, '.bashrc'), exports);
      writeFileSync(join(home, '.bash_profile'), '[ -f ~/.bashrc ] && . ~/.bashrc\n');
    }
    const folder = startFilesFolder(codexHome);
    if (ours) {
      mkdirSync(folder, { recursive: true });
      const texts = startFiles({ own, dir: folder });
      for (const name of START_FILE_NAMES) writeFileSync(join(folder, name), texts[name] ?? '');
    }
    const calls = CALLS(mode);
    const collected: string[] = [];
    const server = model(collected, calls, work, elsewhere);
    writeFileSync(
      join(codexHome, 'config.toml'),
      `model = "fake-model"\nmodel_provider = "fake"\ncheck_for_update_on_startup = false\n[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${server.port}/v1"\nenv_key = "FAKE_KEY"\nwire_api = "responses"\n`,
    );
    const words = [
      ...(ours ? ['env', 'SHLVL=1', ...startFilePrefix(folder)] : []),
      binary as string,
      'exec',
      '--skip-git-repo-check',
      '-s',
      'danger-full-access',
      'go',
    ];
    const child = Bun.spawn(words, {
      cwd: work,
      env: {
        HOME: home,
        CODEX_HOME: codexHome,
        FAKE_KEY: 'x',
        OTEL_SDK_DISABLED: 'true',
        PATH: `${own}:/usr/bin:/bin`,
        // Codex refuses to make its own alias folder in a CODEX_HOME under the temp folder, and a CI run has its home there.
        TMPDIR: join(home, 'tmp'),
      },
      stdout: 'ignore',
      stderr: 'pipe',
      timeout: 120_000,
    });
    const stderr = await new Response(child.stderr).text();
    await child.exited;
    server.stop(true);
    const seen = [...collected];
    if (seen.length === 0) throw new Error(`Codex asked nothing in the ${mode} run: ${stderr.slice(-600)}`);
    if (ours) {
      outputs[mode] = seen;
      patched[mode] = readFileSync(join(work, 'pt.txt'), 'utf8').trim();
    } else {
      plain[mode] = seen;
    }
  };
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'fy-start-files-sit-'));
    await runCodex('bash', false);
    for (const mode of ['bash', 'bash-profile'] as const) await runCodex(mode, true);
    if (zsh !== null) for (const mode of ['zsh-zshenv', 'zsh-zprofile'] as const) await runCodex(mode, true);
  }, 900_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test('red without the files: the person’s file puts the other fy first (the baseline of every row below)', () => {
    expect(plain.bash?.[0]).toContain('fy=');
  });

  for (const mode of ['bash', 'bash-profile'] as const) {
    describe(`bash, ${mode === 'bash' ? 'a .bashrc that puts another folder first' : 'a .bash_profile that builds PATH from nothing'}`, () => {
      test('ours is first in the first command, the second, one in another folder and with login: false, and no name of ours is left', () => {
        for (const row of [0, 1, 2, 3]) {
          const line = outputs[mode]?.[row] ?? '';
          expect(line).toContain('fy=');
          expect(line).toContain('/ownbin/fy');
          expect(line).toContain('/ownbin/pkill');
          expect(line).toContain('names=0');
        }
      });

      test('the rename guard: the second command still sees ours and no name of ours, so the snapshot marker is still the one the files know', () => {
        expect(outputs[mode]?.[1]).toContain('names=0');
        if ((outputs[mode]?.[1] ?? '').includes('otherbin'))
          throw new Error('Codex changed how it starts a command with a snapshot: see start-files.ts');
      });

      test('a typed apply_patch is found and changes the file by a heredoc and by an argument; a patch that is nothing is Codex’s own refusal', () => {
        expect(outputs[mode]?.[5]).toContain('b');
        expect(outputs[mode]?.[6]).toContain('c');
        expect(patched[mode]).toBe('c');
        const refusal = outputs[mode]?.[7] ?? '';
        expect(refusal).toMatch(/rc=[1-9]/u);
      });
    });
  }

  test('everything but PATH is equal to plain Codex: the environment, name by name and value by value', () => {
    const same = (text: string | undefined): string | undefined => text?.replace(/bash-(plain|ours)/gu, 'bash-x');
    expect(same(outputs.bash?.[4])).toBe(same(plain.bash?.[4]));
  });

  describe.skipIf(zsh === null)('zsh, named by the call', () => {
    for (const mode of ['zsh-zshenv', 'zsh-zprofile'] as const)
      test(`${mode === 'zsh-zshenv' ? '.zshenv' : '.zprofile'} puts another folder first: ours is first in all four commands, login and not`, () => {
        for (const row of [0, 1, 2, 3]) {
          const line = outputs[mode]?.[row] ?? '';
          expect(line).toContain('ownbin');
          expect(line).not.toContain('otherbin');
        }
      });
  });
});
