/**
 * Opt-in REAL-WORLD proof that a profile's instruction items reach a real Codex ferret's FIRST model request: a real pinned
 * `codex` (`CODEX_SIT_BINARY`), a real source `fyd` on an empty home (relay directory off), and a made-up `/v1/responses`
 * model on 127.0.0.1 that records every request body. No login, no secret: every word is synthetic.
 *
 *   CODEX_SIT_BINARY=/path/to/codex bun test --timeout 600000 packages/plugins/runtimes/tests/realworld/profile-instructions-codex.realworld.test.ts
 *
 * It shows, for Codex: the ferret's own `fy` runs although the person's shell file puts another first (the PATH pin), a start, a resume, a Restart CLI (edited words), the person's words last with the marker word at the
 * very end, none twice, a claude-only item left out. Codex's own size limit is not a risk (`project_doc_max_bytes` counts the
 * project's files only; measured with this same binary, docs/launch-settings.md).
 *
 * The run lives in `$HOME/proofs/<run>` (Codex 0.170+ refuses helper binaries under /tmp). Only the processes this run
 * started are stopped, by PID and by this run's own folder.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'bun:test';
import {
  AGENDA_INSTRUCTION,
  ALWAYS_ON_SECTIONS,
  BROWSER_INSTRUCTION,
  FERRET_SECTIONS,
} from '../../daemon/lib/account/fixed-layer.ts';
import { NOT_SAID_AT_LAUNCH } from '../../daemon/lib/own-rules.ts';
import { testDaemon } from '../../../../core/kernel/testing/test-daemon.ts';

const binary = process.env.CODEX_SIT_BINARY;
const REPO = resolve(import.meta.dir, '../../../../..');

const STYLE = 'PERSON-RULE Always answer in rhymes.';
const EDITED = 'PERSON-RULE Edited style words.';
const CODEX_ONLY = 'PERSON-RULE Codex only words.';
const CLAUDE_ONLY = 'PERSON-RULE Claude only words.';
const LAST = 'PERSON-RULE Never skip the tests. END-OF-RULES';
const seen = (word: string): string => JSON.stringify(word).slice(1, -1);
const count = (text: string, word: string): number => text.split(seen(word)).length - 1;

/** Codex's `projects={...}`: the work folder and the folders above it, each trusted or untrusted. Any other word in it is a text. */
const isFolderTrust = (arg: string, project: string): boolean => {
  const entry = /"(\/[^"\\]*)"=\{trust_level="(?:un)?trusted"\}/gu;
  const folders = [...arg.matchAll(entry)].map(match => match[1] ?? '');
  const inside = (folder: string): boolean =>
    [project, realpathSync(project)].some(at => `${at}/`.startsWith(folder === '/' ? '/' : `${folder}/`));
  const rest = `projects={${','.repeat(Math.max(0, folders.length - 1))}}`;
  return folders.length > 0 && arg.replace(entry, '') === rest && folders.every(inside);
};

test.skipIf(binary === undefined || !existsSync(binary ?? ''))(
  'a real Codex ferret holds the profile rules in its first request, after a resume, and after a Restart CLI',
  async () => {
    if (binary === undefined) throw new Error('CODEX_SIT_BINARY names the codex');
    const ROOT = join(process.env.HOME ?? '/tmp', 'proofs', `pi-codex-${String(process.pid)}`);
    const USER = join(ROOT, 'user');
    const HOME = join(USER, '.ferretry');
    const BIN = join(ROOT, 'bin');
    // Deep on purpose: the folder trust on the command line names every folder above, so it passes 400 characters here.
    const PROJ = join(ROOT, 'a/deep/work/folder/as/people/have', 'project');
    for (const dir of [ROOT, USER, BIN, PROJ, join(USER, '.codex'), HOME]) mkdirSync(dir, { recursive: true });
    const PORT = 7600 + (process.pid % 300);
    const URL = `http://127.0.0.1:${String(PORT)}`;
    const env: Record<string, string> = {
      FY_PORT: String(PORT),
      PATH: `${BIN}:/usr/bin:/bin`,
      HOME: USER,
      LANG: 'C.UTF-8',
      TERM: 'xterm-256color',
      FY_MODEL_CATALOG: 'off',
      FY_LOCAL_MODELS: 'off',
      FY_RELAY_DIRECTORY_ORIGIN: 'off',
      FY_UPDATE_CHECK: 'off',
    };
    writeFileSync(
      join(BIN, 'fy'),
      `#!/bin/sh\nexec ${process.execPath} ${join(REPO, 'packages/cli/bin/fy.ts')} "$@"\n`,
      { mode: 0o755 },
    );
    for (const tool of ['git', 'tmux']) {
      const found = Bun.which(tool);
      if (found === null) throw new Error(`${tool} is needed`);
      symlinkSync(found, join(BIN, tool));
    }
    // A shim first: it writes every launch's whole command line, then runs the real Codex unchanged.
    const ARGV = join(ROOT, 'argv.log');
    writeFileSync(join(BIN, 'codex'), `#!/bin/sh\nprintf '%s\\0' "$@" >> '${ARGV}'\nexec '${binary}' "$@"\n`, {
      mode: 0o755,
    });
    // The person's interactive shell files put ANOTHER `fy` first (Codex sources a snapshot of them before a login command).
    const OTHER = join(USER, '.local', 'bin'); // a usual place for another fy: only then does a launch pin the ferret's PATH
    mkdirSync(OTHER, { recursive: true });
    writeFileSync(join(OTHER, 'fy'), '#!/bin/sh\necho OTHER\n', { mode: 0o755 });
    for (const file of ['.zshrc', '.bashrc']) writeFileSync(join(USER, file), `export PATH="${OTHER}:$PATH"\n`);
    for (const file of ['.profile', '.bash_profile', '.zprofile'])
      writeFileSync(join(USER, file), '[ -n "$BASH_VERSION" ] && [ -f ~/.bashrc ] && . ~/.bashrc\n');
    Bun.spawnSync(['git', 'init', '-q', '.'], { cwd: PROJ });
    writeFileSync(join(PROJ, 'README.md'), 'x\n');
    Bun.spawnSync(['git', 'add', '.'], { cwd: PROJ });
    Bun.spawnSync(['git', '-c', 'user.email=a@b.test', '-c', 'user.name=t', 'commit', '-q', '-m', 'init'], {
      cwd: PROJ,
    });

    // The made-up model: records every request body, answers one word.
    const requests: string[] = [];
    const model = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        if (request.method === 'GET') return Response.json({});
        requests.push(await request.text());
        const n = requests.length;
        const item =
          n === 1
            ? {
                type: 'function_call',
                id: 'fc1',
                call_id: 'c1',
                name: 'exec_command',
                arguments: JSON.stringify({ cmd: 'echo "which-fy=$(command -v fy)"; fy', workdir: PROJ }),
                status: 'completed',
              }
            : {
                type: 'message',
                id: `m${String(n)}`,
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: `ACK-${String(n)}`, annotations: [] }],
              };
        const response = {
          id: `r${String(n)}`,
          object: 'response',
          created_at: 1,
          model: 'fake-model',
          status: 'completed',
          output: [item],
          usage: { input_tokens: 5, output_tokens: 1, total_tokens: 6 },
        };
        const events = [
          { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
          { type: 'response.output_item.done', output_index: 0, item },
          { type: 'response.completed', response },
        ];
        return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });
    writeFileSync(
      join(USER, '.codex', 'config.toml'),
      `model_provider = "fake"\ncheck_for_update_on_startup = false\n[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${String(model.port)}/v1"\nwire_api = "responses"\n[analytics]\nenabled = false\n`,
    );
    writeFileSync(join(USER, '.codex', 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'synthetic-not-a-real-key' }), {
      mode: 0o600,
    });

    const log = join(ROOT, 'daemon.log');
    // Offline, and gone when this test process is, even if it is killed before its teardown.
    const launch = testDaemon(join(REPO, 'packages/core/kernel/host/fyd.ts'));
    const daemon = Bun.spawn(['setsid', ...launch.cmd], {
      cwd: REPO,
      env: { ...env, ...launch.env },
      stdin: 'ignore',
      stdout: Bun.file(log),
      stderr: Bun.file(log),
    });
    daemon.unref();
    const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
    const waitFor = async (what: string, ok: () => boolean, ms: number): Promise<void> => {
      const from = Date.now();
      while (Date.now() - from < ms) {
        if (ok()) return;
        await sleep(400);
      }
      throw new Error(`timed out: ${what}\n${existsSync(log) ? readFileSync(log, 'utf8').slice(-1500) : ''}`);
    };
    const fy = (args: string[]): { code: number; text: string } => {
      const run = Bun.spawnSync([join(BIN, 'fy'), ...args], { cwd: PROJ, env, stdin: 'ignore', timeout: 120_000 });
      return { code: run.exitCode ?? 99, text: `${run.stdout.toString()}${run.stderr.toString()}` };
    };
    const api = async (method: string, route: string, body?: unknown) => {
      const token = readFileSync(join(HOME, 'state/gate/admin-token'), 'utf8').trim();
      const answer = await fetch(`${URL}${route}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-fy-request-id': crypto.randomUUID(),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await answer.text();
      let json: any;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      return { status: answer.status, text, json };
    };
    const writeConfig = async (file: string, text: string): Promise<void> => {
      const put = await api('PUT', '/v1/config/file', { path: file, text });
      expect(put.status, put.text).toBe(200);
      const etag = put.json?.pending?.etag ?? (put.json?.outcome === 'held' ? put.json.etag : undefined);
      if (etag !== undefined) expect((await api('POST', '/v1/config/confirm', { path: file, etag })).status).toBe(200);
    };

    let ferret = '';
    try {
      await waitFor(
        'the daemon',
        () => /\bfyd \S+ ready \(/u.test(existsSync(log) ? readFileSync(log, 'utf8') : ''),
        240_000,
      );
      const linked = fy(['runtime', 'link', 'codex', '--yes', '--name', 'codex-default']);
      expect(linked.code, linked.text).toBe(0);
      const profileFile = 'profiles/codex-default.yaml';
      const profile = readFileSync(join(HOME, 'config', profileFile), 'utf8');
      await writeConfig('instructions/person-style.yaml', `text: ${JSON.stringify(STYLE)}\n`);
      await writeConfig('instructions/person-codex.yaml', `harness: codex\ntext: ${JSON.stringify(CODEX_ONLY)}\n`);
      await writeConfig('instructions/person-claude.yaml', `harness: claude\ntext: ${JSON.stringify(CLAUDE_ONLY)}\n`);
      await writeConfig('instructions/person-merge.yaml', `text: ${JSON.stringify(LAST)}\n`);
      await writeConfig(
        profileFile,
        `${profile.trimEnd()}\n  - instructions/person-style\n  - instructions/person-codex\n  - instructions/person-claude\n  - instructions/person-merge\n`,
      );
      await sleep(2000);

      const check = (request: string, label: string): void => {
        expect(count(request, STYLE), `${label}: style`).toBe(1);
        expect(count(request, CODEX_ONLY), `${label}: codex-only`).toBe(1);
        expect(count(request, LAST), `${label}: last`).toBe(1);
        expect(request, `${label}: claude-only stays out`).not.toContain('Claude only words');
        expect(request.indexOf(seen(STYLE)), `${label}: order`).toBeLessThan(request.indexOf(seen(LAST)));
        // The person's last word is the last word of the file Codex was given.
        const file = readFileSync(join(HOME, 'state/codex/agent-homes', ferret, 'AGENTS.md'), 'utf8');
        expect(file.trimEnd().endsWith('END-OF-RULES'), `${label}: the person's last word ends AGENTS.md`).toBe(true);
        expect(count(file, STYLE) + count(file, LAST), `${label}: once each in AGENTS.md`).toBe(2);
      };

      // 1. A start.
      const started = await api('POST', '/v1/ferrets', {
        folder: PROJ,
        harness: 'codex',
        mode: 'auto',
        runtime: 'codex-default',
        name: 'Proof',
        prompt: 'TURN1 go',
      });
      expect(started.status, started.text).toBeLessThan(300);
      ferret = String(started.json?.id ?? '');
      await waitFor('the first request', () => requests.length >= 1, 90_000);
      check(requests[0] ?? '', 'start');
      // Ferretry's own rules are in what Codex was given, once each: the always-on sections and the browser rule for everybody, each
      // per-ferret section whose switch is on (Pack mode here; this ferret is an auto one, so no hypermedia), and no Agenda text.
      const first = requests[0] ?? '';
      const own = [
        ...ALWAYS_ON_SECTIONS('fy', false).map(section => section.text),
        BROWSER_INSTRUCTION.off,
        ...FERRET_SECTIONS('fy')
          .filter(section => section.id === 'pack')
          .map(section => section.text),
      ];
      for (const words of own) expect(count(first, words), words.slice(0, 40)).toBe(1);
      for (const section of FERRET_SECTIONS('fy'))
        if (NOT_SAID_AT_LAUNCH.includes(section.id)) expect(count(first, section.text), section.id).toBe(0);
      expect(count(first, AGENDA_INSTRUCTION('fy'))).toBe(0);
      // No rule text stands in a command line: rules reach Codex by AGENTS.md only. No other text of ours either: a long argument is
      // a text, and only the folder trust may be long.
      const noTextInArgv = (label: string): readonly string[] => {
        const log = readFileSync(ARGV, 'utf8');
        for (const words of [...own, STYLE, EDITED, CODEX_ONLY, LAST, AGENDA_INSTRUCTION('fy')])
          expect(log, `${label}: ${words.slice(0, 40)}`).not.toContain(words.slice(0, 48));
        const long = log.split('\0').filter(arg => arg.length > 400);
        const texts = long.filter(arg => !isFolderTrust(arg, PROJ)).map(arg => arg.slice(0, 60));
        expect(texts, `a text stands in the command line of ${label}`).toEqual([]);
        expect(long.length, 'the deep work folder makes the folder trust long').toBeGreaterThan(0);
        return log.split('\0');
      };
      noTextInArgv('the start');
      console.log(`own rules: ${String(own.length)} sections in the first request, once each`);
      // The ferret's own `fy` runs, though the person's interactive file puts another one first (the PATH pin): the answer to the
      // command the model asked for comes back in the second request.
      await waitFor('the answer to the model command', () => requests.length >= 2, 90_000);
      const second = requests[1] ?? '';
      expect(second, 'the pane fy is found, not the one the person file puts first').toContain(
        `which-fy=${join(BIN, 'fy')}`,
      );
      expect(second).not.toContain(`which-fy=${OTHER}`);
      const agents = readFileSync(join(HOME, 'state/codex/agent-homes', ferret, 'AGENTS.md'), 'utf8');
      console.log(
        `start: first request ${String((requests[0] ?? '').length)} bytes; AGENTS.md ${String(agents.length)} bytes`,
      );

      // 2. A resume.
      await sleep(3000);
      fy(['stop', ferret]);
      await sleep(2000);
      const before = requests.length;
      const resumed = await api('POST', `/v1/ferrets/${ferret}/resume`, { message: 'TURN2 go on' });
      expect(resumed.status, resumed.text).toBeLessThan(300);
      await waitFor('a request after the resume', () => requests.length > before, 90_000);
      check(requests.slice(before).join('\n'), 'resume');

      // 3. A Restart CLI after an edit: the edited words arrive, the old ones are gone.
      await writeConfig('instructions/person-style.yaml', `text: ${JSON.stringify(EDITED)}\n`);
      await sleep(2000);
      const restarted = await api('POST', '/v1/restarts', { scope: 'ids', ids: [ferret], when: 'now' });
      expect(restarted.status, restarted.text).toBe(200);
      await sleep(8000);
      const mark = requests.length;
      expect(fy(['send', ferret, 'TURN3 go on']).code).toBe(0);
      await waitFor('a request after the restart', () => requests.length > mark, 90_000);
      const last = requests.slice(mark).join('\n');
      expect(last).toContain('Edited style words.');
      // A resumed conversation keeps what it was told before (its history is replayed), so the old words are looked for in
      // the file the launch wrote, not in the request.
      const home = readFileSync(join(HOME, 'state/codex/agent-homes', ferret, 'AGENTS.md'), 'utf8');
      expect(home).toContain('Edited style words.');
      expect(home).not.toContain(STYLE);
      // The replayed history holds the first copy of the person's last word and the new file the second: at least the new one is there.
      expect(count(last, LAST)).toBeGreaterThanOrEqual(1);
      // The log grows with every launch: a start, a resume and a restart are in it now, and the last two resume the conversation.
      const resumes = noTextInArgv('the resume or the restart').filter(arg => arg === 'resume').length;
      expect(resumes, 'the resume and the restart are in the log').toBeGreaterThanOrEqual(2);
      console.log(`restart: edited words present, old words gone, ${String(requests.length)} requests in all`);
    } finally {
      try {
        if (ferret !== '') fy(['stop', ferret]);
      } catch {
        /* best effort */
      }
      await sleep(1500);
      try {
        process.kill(daemon.pid, 'SIGTERM');
      } catch {
        /* gone */
      }
      await sleep(2500);
      // Only processes that carry this run's own unique folder in their command line.
      for (const row of Bun.spawnSync(['ps', '-eo', 'pid=,args=']).stdout.toString().split('\n')) {
        const match = /^\s*(\d+)\s+(.*)$/u.exec(row);
        if (match !== null && Number(match[1]) !== process.pid && (match[2] ?? '').includes(ROOT)) {
          try {
            process.kill(Number(match[1]), 'SIGTERM');
          } catch {
            /* gone */
          }
        }
      }
      model.stop(true);
      if (process.env.KEEP !== '1') rmSync(ROOT, { recursive: true, force: true });
    }
  },
  600_000,
);
