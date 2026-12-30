/**
 * TWO LOGINS OF ONE TOOL ON ONE MACHINE, whole: the REAL daemon, the REAL `fy`, a REAL terminal, and the stand-in `claude` or the REAL
 * pinned Codex. Each login has a sign-in Ferretry keeps (made up), and what is left on it is known the ways it is in life:
 *   - Claude hands its numbers to the status line of its own settings after an answer (`fy statusline`, really run);
 *   - Codex writes them into its rollout, which the daemon reads every 30 seconds;
 *   - the daemon asks the maker for the free number of ONE login. The maker is a stand-in here: every request to it is sent to a server
 *     of the test, which counts them. (The Codex logins hold a key, for which there is nothing to ask.)
 * Nothing waits for the Warden's own timer: {@link TwoLoginsWorld.look} is one of its rounds, asked for by the owner.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Limits, Reply } from './claude-turns.ts';
import type { FreshDaemon } from './fresh-daemon.ts';
import { eventually, OverWorld, ScriptedModel } from './over-world.ts';
import { type ScriptedHarness, scriptedClaude, scriptedCodex } from './scripted-harness.ts';

export type Tool = 'claude-code' | 'codex';

/** The two logins, and the runtime on each. */
export type LoginName = 'first' | 'second';
const LOGINS: readonly LoginName[] = ['first', 'second'];
const runtimeOf = (login: LoginName): string => `on-${login}`;

/** One thing the model was asked: on which login, how many messages the tool held, and the newest one. */
interface Asked {
  readonly ferret: string;
  readonly login: LoginName | undefined;
  readonly latest: string;
  readonly called: boolean;
}

/** Decides an answer from what was asked; `undefined`: plain words that end the turn. */
type Script = (asked: Asked) => Promise<Reply | undefined> | Reply | undefined;

/** The model of both logins: it plays the test's script and hands every answer the numbers of the login it was asked on. */
class TwoLoginsModel extends ScriptedModel {
  readonly asked: Asked[] = [];
  script: Script = () => undefined;
  /** The login a ferret is on, for the tool that does not say it. */
  onLogin: (ferret: string) => Promise<LoginName | undefined> = async () => undefined;
  /** What the tool does with its own sign-in before it asks: one whose short token has ended is renewed. */
  renews: (login: LoginName) => Promise<void> = async () => undefined;

  constructor(private readonly used: ReadonlyMap<LoginName, number>) {
    super();
  }

  override async answer(messages: readonly string[], called: boolean, store = '', ferret = ''): Promise<Reply> {
    const login = LOGINS.find(each => store.split(path.sep).includes(each)) ?? (await this.onLogin(ferret));
    const asked: Asked = { ferret, login, latest: messages.at(-1) ?? '', called };
    this.asked.push(asked);
    if (login !== undefined) await this.renews(login);
    // No model answers at once: the harness's report that a turn began is sent beside the turn.
    await Bun.sleep(300);
    const reply = (await this.script(asked)) ?? { say: `answer ${String(this.asked.length)}` };
    return login === undefined ? reply : { ...reply, limits: limitsAt(this.used.get(login) ?? 0) };
  }
}

const HOUR_MS = 3_600_000;
/** One reset for the whole run: a window is the same window at every reading. */
const RESET_MS = Math.ceil(Date.now() / HOUR_MS) * HOUR_MS + 3 * HOUR_MS;
const limitsAt = (percent: number): Limits => ({
  five_hour: { used_percentage: percent, resets_at: RESET_MS / 1000 },
  seven_day: { used_percentage: 10, resets_at: (RESET_MS + 48 * HOUR_MS) / 1000 },
});

export class TwoLoginsWorld {
  private constructor(
    private readonly over: OverWorld,
    private readonly tool: Tool,
    readonly model: TwoLoginsModel,
    private readonly used: Map<LoginName, number>,
    /** The logins the maker was asked about, in order. */
    readonly makerAsked: readonly LoginName[],
    /** The logins whose short token has ended: the maker refuses it, as in life. */
    private readonly rested: Set<LoginName>,
    /** The logins the maker refused a number of, in order. */
    readonly makerRefused: readonly LoginName[],
    private readonly ends: readonly (() => Promise<void>)[],
  ) {}

  /** `rested`: a login that has not been used for so long that its short token has ended before Ferretry ever read a number of it. */
  static async start(tool: Tool, more: { readonly rested?: LoginName } = {}): Promise<TwoLoginsWorld> {
    const used = new Map<LoginName, number>(LOGINS.map(login => [login, 10]));
    const makerAsked: LoginName[] = [];
    const rested = new Set<LoginName>(more.rested === undefined ? [] : [more.rested]);
    const makerRefused: LoginName[] = [];
    const maker = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: request => {
        const login = LOGINS.find(each => request.headers.get('authorization') === `Bearer made-up-${each}`);
        if (login === undefined) return new Response('{}', { status: 401 });
        if (rested.has(login)) {
          makerRefused.push(login);
          return Response.json({ type: 'error', error: { type: 'authentication_error' } }, { status: 401 });
        }
        makerAsked.push(login);
        return Response.json({
          five_hour: { utilization: used.get(login) ?? 0, resets_at: new Date(RESET_MS).toISOString() },
          seven_day: { utilization: 10, resets_at: new Date(RESET_MS + 48 * HOUR_MS).toISOString() },
        });
      },
    });
    const model = new TwoLoginsModel(used);
    const harness: ScriptedHarness = tool === 'codex' ? scriptedCodex(model) : scriptedClaude(model);
    const ends = [async () => await harness.stop(), async () => await maker.stop(true)];
    try {
      const over = await OverWorld.start(tool, model, {
        ...harness.options,
        // A job of `fy job run` counts as kept only when the daemon knows the `fy` that holds on to it.
        daemonNamed: 'bun',
        backgroundDelaySeconds: 0,
        makerAt: `http://127.0.0.1:${String(maker.port)}`,
      });
      const world = new TwoLoginsWorld(over, tool, model, used, makerAsked, rested, makerRefused, [
        async () => await over.daemon.stop(),
        ...ends,
      ]);
      model.renews = async login => {
        if (rested.delete(login)) await world.#signIn(login);
      };
      model.onLogin = async ferret => (ferret === '' ? undefined : await world.loginOf(ferret));
      try {
        await world.#addLogins();
      } catch (error) {
        await over.daemon.stop();
        throw error;
      }
      return world;
    } catch (error) {
      for (const end of ends) await end();
      throw error;
    }
  }

  get daemon(): FreshDaemon {
    return this.over.daemon;
  }

  async stop(): Promise<void> {
    for (const end of this.ends) await end();
  }

  /**
   * What is used of the 5-hour window of a login from now on, in percent: the tool says it after its next answer, the maker when asked.
   * A ferret's status line starts `fy` once in 30 seconds; its stamp is made old here, so no test waits for that.
   */
  async uses(login: LoginName, percent: number): Promise<void> {
    this.used.set(login, percent);
    for await (const stamp of new Bun.Glob('**/usage-stamp-*').scan({
      cwd: this.daemon.home,
      absolute: true,
      dot: true,
    }))
      await writeFile(stamp, '0');
  }

  /** The login has not been used for hours: its short token has ended, and the one that renews it is still good. */
  async rests(login: LoginName): Promise<void> {
    this.rested.add(login);
    await this.#signIn(login);
  }

  async ok(method: string, route: string, body?: unknown, requestId?: string): Promise<any> {
    const answer = await this.daemon.call(method, route, body, requestId);
    if (answer.status >= 300)
      throw new Error(`${method} ${route}: ${String(answer.status)} ${answer.text}\n${this.why()}`);
    return answer.json;
  }

  async #addLogins(): Promise<void> {
    const profile = (await this.ok('GET', '/v1/runtimes')).runtimes[0]?.profile as string;
    for (const login of LOGINS) {
      await this.#change('/v1/logins/changes', { kind: 'login.add', id: login, harness: this.tool });
      // Said in words: between logins nobody answered for, the Warden only asks during the first hour.
      await this.#change('/v1/logins/changes', { kind: 'login.auto-move', id: login, allowed: true });
      await this.#signIn(login);
      const change = { kind: 'runtime.put', name: runtimeOf(login), credential: login, profile };
      await this.#change('/v1/runtimes/proposals', { change: { ...change, create: true, addAnother: true } });
    }
  }

  /** A reviewed change, applied. One whose ground moved between the two (the daemon says so) is looked at again, as a person does. */
  async #change(route: string, body: unknown): Promise<void> {
    for (let again = 0; ; again += 1) {
      const staged = await this.ok('POST', route, body);
      const applied = await this.daemon.call('POST', `${route}/${String(staged.id)}/apply`, {});
      if (applied.status < 300) return;
      if (applied.json?.code !== 'fleet_change_stale' || again === 5)
        throw new Error(`${route}: ${String(applied.status)} ${applied.text}`);
      await Bun.sleep(300);
    }
  }

  /** The made-up sign-in of a login, as the tool itself would have left it there. */
  async #signIn(login: LoginName): Promise<void> {
    const store = path.join(this.daemon.home, 'state/logins/credentials', login);
    await mkdir(path.join(store, 'sign-in'), { recursive: true, mode: 0o700 });
    if (this.tool === 'codex')
      await writeFile(path.join(store, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: `made-up-${login}` }), {
        mode: 0o600,
      });
    else {
      await writeFile(
        path.join(store, '.credentials.json'),
        JSON.stringify({
          claudeAiOauth: {
            accessToken: `made-up-${login}`,
            refreshToken: `made-up-refresh-${login}`,
            expiresAt: Date.now() + (this.rested.has(login) ? -1 : 8) * HOUR_MS,
            scopes: ['user:inference', 'user:profile'],
          },
        }),
        { mode: 0o600 },
      );
      await writeFile(
        path.join(store, 'sign-in/.claude.json'),
        JSON.stringify({
          oauthAccount: { accountUuid: `account-${login}`, organizationUuid: `organization-${login}` },
        }),
        { mode: 0o600 },
      );
    }
  }

  /** A move keeps the model, so the other login must list it: the stand-in Codex's own made-up one is on no list, so a listed one is named. */
  async #listedModel(login: LoginName): Promise<{ readonly model?: string }> {
    if (this.tool !== 'codex') return {};
    const rows = (await this.ok('GET', '/v1/runtimes')).runtimes as { name: string; models?: { choices: any[] } }[];
    const choices = rows.find(row => row.name === runtimeOf(login))?.models?.choices ?? [];
    const model = choices.find(choice => choice.available === true)?.id as string | undefined;
    if (model === undefined) throw new Error(`${login} lists no model: ${JSON.stringify(rows)}`);
    return { model };
  }

  /** A ferret started by a person on that login, with these words. */
  async ferret(login: LoginName, prompt: string, more: Readonly<Record<string, unknown>> = {}): Promise<string> {
    const request = {
      folder: this.daemon.project,
      harness: this.tool,
      mode: 'auto',
      runtime: runtimeOf(login),
      ...(await this.#listedModel(login)),
      prompt,
      ...more,
    };
    // On a loaded machine the tool can be so slow to draw that its first words are not typed. Nothing was started then, and the answer says
    // to start it again: a person would, once.
    const first = await this.daemon.call('POST', '/v1/ferrets', request);
    if (first.status < 300) return first.json.id as string;
    if (first.status !== 503 || !first.text.includes('Start it again'))
      throw new Error(`POST /v1/ferrets: ${String(first.status)} ${first.text}\n${this.why()}`);
    console.log(`started again: ${first.text}`);
    return (await this.ok('POST', '/v1/ferrets', request)).id as string;
  }

  async read(id: string): Promise<any> {
    return await this.ok('GET', `/v1/ferrets/${id}`);
  }

  /** The login the ferret is on now, by either of its runtimes: a login that is added brings one of its own name, and the Warden may take that one. */
  async loginOf(id: string): Promise<LoginName | undefined> {
    const { runtime } = await this.read(id);
    return LOGINS.find(login => runtimeOf(login) === runtime || login === runtime);
  }

  async state(id: string, wanted: string): Promise<void> {
    await this.met(`${id} is ${wanted}`, async () => (await this.read(id)).state === wanted);
  }

  async send(id: string, message: string): Promise<void> {
    const sendId = crypto.randomUUID();
    await this.ok('POST', `/v1/ferrets/${id}/send`, { message, sendId }, sendId);
  }

  /** What the daemon knows to be used of the 5-hour window of a login. */
  async known(login: LoginName): Promise<number | undefined> {
    return (await this.#usage(login))?.fiveHour?.usedPercent;
  }

  async #usage(login: LoginName): Promise<{ at?: string; fiveHour?: { usedPercent?: number } } | undefined> {
    const rows = (await this.ok('GET', '/v1/logins')).logins as { id: string; usage?: any }[];
    return rows.find(row => row.id === login)?.usage;
  }

  /**
   * Waits until the daemon knows this number of the login the ferret rests on. A number Codex wrote before the daemon first looked at the
   * ferret's turns is not taken (it could be another login's), so there one more turn brings it.
   */
  async settles(id: string, login: LoginName, percent: number): Promise<void> {
    await this.state(id, 'idle');
    await this.freshens(id, login);
    await this.met(`${String(percent)} is known`, async () => (await this.known(login)) === percent);
    await this.state(id, 'idle');
  }

  /** A target needs a number of the last 90 seconds. The maker is asked for a Claude login's; a Codex login that holds a key has only its own turns. */
  async freshens(id: string, login: LoginName): Promise<void> {
    if (this.tool !== 'codex') return;
    const from = Date.now();
    await this.send(id, 'Say hello again.');
    await this.met(`a new number of ${login}`, async () => Date.parse((await this.#usage(login))?.at ?? '') >= from);
    await this.state(id, 'idle');
  }

  /** One round of the Warden, now. */
  async look(): Promise<any> {
    return await this.ok('POST', '/v1/warden/run', {});
  }

  /** Since when the Warden waits for this ferret's jobs, by its own note; nothing where it does not. `change` moves that note. */
  async waitsSince(id: string, change?: (at: number) => number): Promise<string | undefined> {
    const file = path.join(this.daemon.home, 'state/warden/state.json');
    const state = JSON.parse(await readFile(file, 'utf8')) as Record<string, any>;
    const asked = Object.values(state).find(value => value?.sessions?.[id]?.asked !== undefined)?.sessions[id].asked;
    if (asked === undefined || change === undefined) return asked?.at;
    asked.at = new Date(change(Date.parse(asked.at))).toISOString();
    await writeFile(file, JSON.stringify(state));
    return asked.at;
  }

  /** The Warden began to wait for its jobs five minutes earlier than it did. */
  async waitedFiveMinutes(id: string): Promise<void> {
    await this.waitsSince(id, at => at - 5 * 60_000);
  }

  /** What the Warden wrote down of this ferret, newest first. */
  async wardenSaid(id: string): Promise<readonly { action: string; outcome: string; detail: string }[]> {
    const status = await this.ok('GET', '/v1/warden/status');
    return ((status.actions ?? status.lastRun?.actions ?? []) as any[]).filter(
      row => (row.sessionId ?? row.ferret) === id,
    );
  }

  why(): string {
    const asked = this.model.asked
      .map(
        each => `  ${each.ferret.slice(-4)} ${String(each.login)} ${each.latest.replaceAll(/\s+/gu, ' ').slice(-160)}`,
      )
      .filter((line, at, lines) => line !== lines[at - 1]);
    return `the model was asked:\n${asked.join('\n')}\nthe daemon: ${this.daemon.logs().slice(-2_000)}`;
  }

  /** Waits for it; a wait that ends without it says what the Warden did and knew. */
  async met(what: string, is: () => boolean | Promise<boolean>): Promise<void> {
    await eventually(what, is, () => this.why()).catch(async (error: unknown) => {
      const status = await this.daemon.call('GET', '/v1/warden/status');
      const logins = (await this.ok('GET', '/v1/logins')).logins as { id: string; usage?: unknown }[];
      const ferrets = (await this.daemon.call('GET', '/v1/ferrets')).json?.ferrets as any[] | undefined;
      const log = (await readFile(path.join(this.daemon.home, 'logs/fyd.log'), 'utf8'))
        .split('\n')
        .filter(line => /warden|move|STUCK|"level":"error"/u.test(line))
        .slice(-30);
      throw new Error(
        [
          String(error),
          `the Warden: ${JSON.stringify(status.json?.actions).slice(0, 3_000)}`,
          ...logins.map(login => `login ${login.id}: ${JSON.stringify(login.usage)}`),
          ...(ferrets ?? []).map(each => `ferret ${String(each.id)}: ${String(each.runtime)} ${String(each.state)}`),
          `the maker was asked: ${this.makerAsked.join(', ')}`,
          ...log.map(line => line.slice(0, 500)),
        ].join('\n'),
      );
    });
  }
}
