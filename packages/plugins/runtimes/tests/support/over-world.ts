/**
 * What the whole-way tests of "a helper's turn ended without done" share: the REAL daemon, the REAL `fy`, and a model scripted by the
 * words a ferret was given. Which harness stands between the daemon and that model is the test's own (`over-without-done*.sit.test.ts`).
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Reply } from './claude-turns.ts';
import { type FreshDaemon, type FreshDaemonOptions, startFreshDaemon } from './fresh-daemon.ts';

const FY = path.resolve(import.meta.dir, '../../../../cli/bin/fy.ts');
/** What the question says, whatever the binary's name. */
const QUESTION = 'Your turn is over and nothing of yours is running';

/** How long the command runs that a helper told `BG_GO` leaves behind: well over the 5 s after which an idle helper is asked. */
export const BACKGROUND_SECONDS = 20;

/** What a helper does when the question reaches it: answer in words, say done, answer only once the test lets it, or ask its lead. `waits`
 *  and `tells` act in the FIRST turn: declare a wait that names nothing, or write to `lead` without knowing its name. */
export type Mode = 'plain' | 'done' | 'hold' | 'asks' | 'waits' | 'tells';
/** The last words of a helper that needs its lead. */
export const NEEDS_LEAD = 'Which colour does the gate get, green or blue?';
export type { Reply };

/** One request of a ferret to the model: whose it is (the tag in its first prompt), what kind, and the newest message. */
interface Seen {
  readonly tag: string;
  readonly kind: 'first' | 'question' | 'again' | 'other';
  readonly latest: string;
}

/** The scripted model: it knows a ferret by the words it was started with, and remembers what each one was told. */
export class ScriptedModel {
  readonly modes = new Map<string, Mode>();
  /** What one ferret answers, by the test that owns it; `undefined` leaves the answer to its mode. */
  readonly scripts = new Map<string, (kind: string) => Reply | undefined | Promise<Reply | undefined>>();
  readonly #held = Promise.withResolvers<void>();
  readonly #seen: Seen[] = [];
  readonly #prompts = new Map<string, string>();

  /**
   * A ferret is not typed its prompt: it is told to read `turns/turn-001.md`, which holds the words the test gave. The model
   * reads that same file (it is on this computer) to know whose request it answers and what that ferret was asked.
   */
  async #promptOf(messages: readonly string[]): Promise<string> {
    const file = /([^\s"\\]+\/turns\/turn-001\.md)/u.exec(messages.join('\n'))?.[1];
    if (file === undefined) return '';
    for (let tries = 0; !this.#prompts.has(file) && tries < 20; tries += 1) {
      if (await Bun.file(file).exists()) this.#prompts.set(file, await Bun.file(file).text());
      else await Bun.sleep(100);
    }
    return this.#prompts.get(file) ?? '';
  }

  /**
   * `messages`: what the ferret was told, oldest first. `called`: a tool call was already made in this turn. `store`: the sign-in
   * folder the tool was launched with, and `ferret` whose pane it runs in (the stand-in `claude` alone says them).
   */
  async answer(messages: readonly string[], called: boolean, _store?: string, _ferret?: string): Promise<Reply> {
    const prompt = await this.#promptOf(messages);
    const tag = /(LEAD-\d|LEAD|HELPER-\d)-GO/u.exec(prompt)?.[1] ?? '?';
    const latest = messages.at(-1) ?? '';
    const asked = latest.includes(QUESTION);
    // A request that follows a tool call of the same turn is that turn going on, not a new question or a new message.
    const kind: Seen['kind'] = called
      ? 'other'
      : asked
        ? 'question'
        : latest.includes('GO_ON')
          ? 'again'
          : latest.includes('turn-001.md')
            ? 'first'
            : 'other';
    this.#seen.push({ tag, kind, latest: latest.replaceAll(/\s+/gu, ' ') });
    const n = this.#seen.length;
    const mode = this.modes.get(tag) ?? 'plain';
    // No model answers at once: the harness's report that a turn began is sent beside the turn, and an answer of 0 ms could overtake it.
    await Bun.sleep(1_000);
    const scripted = await this.scripts.get(tag)?.(kind);
    if (scripted !== undefined) return scripted;
    if (kind === 'question' && mode === 'hold') await this.#held.promise;
    if (kind === 'question' && mode === 'done') return { run: 'fy signal done "x"' };
    if (kind === 'question' && mode === 'asks') return { say: NEEDS_LEAD };
    if (kind === 'first' && mode === 'waits') return { run: 'fy signal waiting' };
    if (kind === 'first' && mode === 'tells') return { run: 'fy send lead "GO_ON says the helper" --kind blocker' };
    if (kind === 'first' && prompt.includes('BG_GO'))
      return { run: `sleep ${String(BACKGROUND_SECONDS)}`, background: true };
    return { say: `answer ${String(n)} of ${tag}` };
  }

  /** Lets the held answer go. */
  release(): void {
    this.#held.resolve();
  }

  kindsOf(tag: string): string[] {
    return this.#seen.filter(s => s.tag === tag).map(s => s.kind);
  }

  /** Whether any ferret's newest message held `words`. */
  told(words: string): boolean {
    return this.#seen.some(s => s.latest.includes(words));
  }

  questionsOf(tag: string): number {
    return this.kindsOf(tag).filter(kind => kind === 'question').length;
  }

  /** What it was asked, for the text of a failure. */
  story(): string {
    return this.#seen.map(s => `  ${s.tag} ${s.kind}: ${s.latest.slice(0, 160)}`).join('\n');
  }
}

export async function eventually(
  what: string,
  met: () => boolean | Promise<boolean>,
  why: () => string,
  ms = 120_000,
): Promise<void> {
  const until = Date.now() + ms;
  while (!(await met())) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}; ${why()}`);
    await Bun.sleep(250);
  }
}

/** How a `fy` run ended and what it printed. */
export interface Ended {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

export class OverWorld {
  private constructor(
    readonly daemon: FreshDaemon,
    readonly model: ScriptedModel,
    private readonly harness: string,
    private readonly runtime: string,
  ) {}

  /** A daemon with limits off (as the owner does it at the machine, so no systemd scope is asked for) and `harness` imported. */
  static async start(harness: string, model: ScriptedModel, options: FreshDaemonOptions): Promise<OverWorld> {
    const { daemonNamed } = options;
    const runtime = daemonNamed === undefined ? process.execPath : `$(dirname "$0")/${daemonNamed}`;
    const daemon = await startFreshDaemon({
      ...options,
      clientBesideDaemon: `#!/bin/sh\nexec "${runtime}" "${FY}" "$@"\n`,
    });
    try {
      const settled = Bun.sleep(16_000);
      await writeFile(path.join(daemon.home, 'config/limits.yaml'), 'enabled: false\n');
      for (let tries = 0, confirmed = false; !confirmed && tries < 100; tries += 1) {
        const status = await daemon.call('GET', '/v1/config/status');
        for (const item of (status.json?.pending ?? []) as { path: string; etag: string }[]) {
          if (!item.path.startsWith('limits')) continue;
          await daemon.call('POST', '/v1/config/confirm', { path: item.path, etag: item.etag });
          confirmed = true;
        }
        if (!confirmed) await Bun.sleep(300);
      }
      const staged = await daemon.call('POST', '/v1/runtimes/proposals', {
        change: { kind: 'setup.import', include: [harness] },
      });
      const applied = await daemon.call('POST', `/v1/runtimes/proposals/${String(staged.json?.id)}/apply`, {});
      if (applied.status !== 200) throw new Error(`the import of ${harness} failed: ${staged.text} ${applied.text}`);
      await settled;
      const runtimes = (await daemon.call('GET', '/v1/runtimes')).json.runtimes as { name: string }[];
      return new OverWorld(daemon, model, harness, runtimes[0]?.name ?? '');
    } catch (error) {
      await daemon.stop();
      throw error;
    }
  }

  async ferret(tag: string, prompt: string, parent?: string): Promise<string> {
    const started = await this.daemon.call('POST', '/v1/ferrets', {
      folder: this.daemon.project,
      harness: this.harness,
      mode: 'auto',
      runtime: this.runtime,
      prompt: `${tag}-GO ${prompt}`,
      ...(parent === undefined ? {} : { parent }),
    });
    if (started.status !== 201) throw new Error(`${tag} did not start: ${String(started.status)} ${started.text}`);
    return started.json.id as string;
  }

  /** A real `fy`, as the owner at this machine runs it. */
  fy(...args: string[]) {
    const { bin, userHome, home, url } = this.daemon;
    const child = Bun.spawn([process.execPath, FY, ...args], {
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        HOME: userHome,
        FERRETRY_TEST: process.env.FERRETRY_TEST ?? '1',
        FY_HOME: home,
        FY_URL: url,
        LANG: 'C.UTF-8',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const out = new Response(child.stdout as ReadableStream).text();
    const err = new Response(child.stderr as ReadableStream).text();
    return {
      end: () => child.kill('SIGTERM'),
      /** How it ended; it is ended by the test after `ms` (exit 143). */
      done: async (ms: number): Promise<Ended> => {
        const timer = setTimeout(() => child.kill('SIGTERM'), ms);
        const code = await child.exited;
        clearTimeout(timer);
        return { code, out: await out, err: await err };
      },
    };
  }

  /** Fails with the whole story unless the wait ended with `code`. */
  async endedWith(code: number, id: string, ended: Ended): Promise<void> {
    if (ended.code !== code)
      throw new Error(`fy wait should end with ${String(code)}; ${await this.#explain(id, ended)}`);
  }

  /** What to read when a wait does not end as it should: the model's requests, the route's own answer, what is stored and shown. */
  async #explain(id: string, ended: Ended): Promise<string> {
    const route = await this.daemon.call('POST', `/v1/ferrets/${id}/waited`, { forSeconds: 5 });
    const row = await this.daemon.call('GET', `/v1/ferrets/${id}`);
    const queue = await this.fy('queue', id).done(20_000);
    const { home } = this.daemon;
    const tmux = ['tmux', '-S', path.join(home, 'state/terminals/tmux.sock')];
    const panes = await new Response(
      Bun.spawn([...tmux, 'list-panes', '-a', '-F', '#{session_name} #{pane_id} #{pane_current_command}'], {
        stderr: 'ignore',
      }).stdout,
    ).text();
    const pane =
      panes
        .split('\n')
        .find(line => line.includes(id))
        ?.split(' ')[1] ?? '';
    const screen = await new Response(
      Bun.spawn([...tmux, 'capture-pane', '-p', '-t', pane], { stderr: 'ignore' }).stdout,
    ).text();
    const files: string[] = [];
    for await (const file of new Bun.Glob(`state/**/${id}/**/{over-asked.json,sends.jsonl,queue.jsonl}`).scan({
      cwd: home,
      absolute: true,
    }))
      files.push(file, ...(await Bun.file(file).text()).split('\n').map(line => `  ${line.slice(0, 380)}`));
    return [
      `exit ${String(ended.code)}; stdout: ${ended.out}; stderr: ${ended.err}`,
      `model:\n${this.model.story()}`,
      `the route says: ${String(route.status)} ${route.text}`,
      `the ferret: ${JSON.stringify({ ...row.json, launches: undefined })
        .replaceAll(',"', ',\n  "')
        .slice(0, 1800)}`,
      `its queue: ${queue.out}${queue.err}`,
      `panes: ${panes}`,
      `its screen: ${screen.trimEnd()}`,
      ...files,
      `daemon log: ${this.daemon
        .logs()
        .split('\n')
        .filter(line => /over-asked|turn-done|hook|warn|error/iu.test(line))
        .slice(-25)
        .join('\n')}`,
    ].join('\n');
  }

  async isRunning(id: string): Promise<boolean> {
    const row = await this.daemon.call('GET', `/v1/ferrets/${id}`);
    return row.status === 200 && row.json.state !== 'stopped';
  }
}
