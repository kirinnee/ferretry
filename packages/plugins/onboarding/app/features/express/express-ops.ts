/**
 * WHAT EXPRESS DOES ON THE MACHINE, over the routes that already exist: nothing here is a second way to make a login, install a tool or start
 * a ferret, and nothing new is stored.
 *
 *   key       file it in the secret store -> add the login that names it -> ask the provider (Logins' own free Test)
 *             A key the provider refuses is taken away again, login and secret, so a second try starts clean and nothing broken is left.
 *   tool      install the one tool the login runs in, when it is not here (Runtimes' one install route, with the plan the scan showed)
 *   default   the runtime this login makes becomes the machine's default when no default can start (so New ferret is never a derived guess)
 *   hello     register a small project, start one ferret on that runtime, wait for its first words: the test IS the first real answer
 *
 * THE KEY goes in the body of one request, `POST /v1/secrets`, and nowhere else: not in an error, a sentence, a log or the kept place.
 */
import { FerretStateSchema, startFingerprintText } from '@ferretry/core-ferrets/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  LoginChangeOutcomeSchema,
  LoginChangeSchema,
  LoginChangeViewSchema,
  LoginListSchema,
  LoginTestResultSchema,
  HarnessLoginFlowSchema,
  type HarnessLoginFlow,
  HarnessLoginStartRequestSchema,
  HarnessLoginSubmissionSchema,
  HarnessLoginSubmitRequestSchema,
  type LoginChange,
  type LoginUsage,
  ProviderPresetCatalogSchema,
  type ProviderPresetView,
} from '@ferretry/plugin-logins/contract';
import {
  AccountChangeRequestSchema,
  MachineViewSchema,
  ProposalApplyRequestSchema,
  SetupScanSchema,
  ToolInstallResultSchema,
} from '@ferretry/plugin-runtimes/contract';
import { z } from 'zod';
import {
  answerProblem,
  type ExpressTool,
  type Have,
  type KeyAnswer,
  type KeyPrefixes,
  toolName,
} from './express-model.ts';

export type Client = Pick<PluginClient, 'call'>;

const SecretNamesSchema = z.object({ secrets: z.array(z.object({ name: z.string() })) });
/** Only what Express reads of a runtime. */
const RuntimesSchema = z.object({
  runtimes: z.array(
    z.object({
      name: z.string(),
      wrapper: z.string(),
      harness: z.string(),
      credential: z.object({ id: z.string() }),
      launch: z.object({ available: z.boolean() }),
    }),
  ),
});
const StagedSchema = z.object({ id: z.string().min(1) });
const FolderSchema = z.object({ path: z.string().min(1) });
const ProjectSchema = z.object({ path: z.string().min(1) });
const StartedSchema = z.object({ id: z.string().min(1) });
const RowsSchema = z.object({
  rows: z.array(z.object({ kind: z.string(), text: z.string().optional() })),
});
const FerretsSchema = z.array(z.object({ id: z.string(), login: z.string().optional(), state: FerretStateSchema }));
const FerretSchema = z.object({ name: z.string().optional(), state: FerretStateSchema });
/** The question a ferret waits on, its words only. */
const QuestionSchema = z.object({ question: z.object({ text: z.string() }).nullable() });

/** A piece of work on the machine that is given a time, and can be stopped. */
export interface Run<T> {
  /** What it came to, or a failure once the time is over. */
  readonly answer: Promise<T>;
  /** Asks the machine for nothing more. What was asked already may still land: `settled` says when that is over. */
  readonly stop: () => void;
  /** The work itself has ended, also after its time. Never fails. Only then can what it made be taken away for good. */
  readonly settled: Promise<void>;
}
/** Nothing here waits for ever on a machine that went silent, and nothing it does late goes unseen. */
export function runFor<T>(
  client: Client,
  ms: number,
  work: (client: Client) => Promise<T>,
  /** The time counts only while nothing else the page started still works on the same line (programs that download beside it). */
  stillWorking?: () => boolean,
): Run<T> {
  let open = true;
  const stop = (): void => {
    open = false;
  };
  const line: Client = {
    call: ((...asked: Parameters<Client['call']>) =>
      open ? client.call(...asked) : Promise.reject(new Error(NO_ANSWER))) as Client['call'],
  };
  const working = work(line);
  const settled = working.then(
    () => undefined,
    () => undefined,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    const arm = (): void => {
      timer = setTimeout(() => {
        if (open && stillWorking?.() === true) {
          arm();
          return;
        }
        stop();
        reject(new Error(NO_ANSWER));
      }, ms);
    };
    arm();
  });
  void settled.then(() => clearTimeout(timer));
  return { answer: Promise.race([working, late]), stop, settled };
}

const NO_ANSWER = 'This computer did not answer. Check that it is awake, then try again.';
const UNREADABLE = 'This computer answered something this page does not understand. Reload the page, then try again.';
/** The daemon's own sentence when it gave one; never the reader's own complaint about an answer's shape. */
export const wordsOf = (cause: unknown): string =>
  cause instanceof z.ZodError
    ? UNREADABLE
    : cause instanceof Error && cause.message.trim() !== ''
      ? cause.message.trim()
      : NO_ANSWER;

/** What the login is made with for ONE tool: each plain variable's own value, and the key by the name it is filed under. */
export function loginEnvironment(
  preset: Pick<ProviderPresetView, 'variables'>,
  tool: ExpressTool,
  secret: string,
): Readonly<Record<string, string>> {
  const env: Record<string, string> = {};
  for (const variable of preset.variables) {
    if (!variable.harnesses.includes(tool)) continue;
    if (variable.kind === 'secret') env[variable.name] = `\${secret:${secret}}`;
    else if ((variable.value ?? '').trim() !== '' || variable.allowEmpty) env[variable.name] = variable.value ?? '';
  }
  return env;
}

/** The first free one of `name`, `name_2`, `name_3`…: a key a working login may be using is never written over. */
export const freeName = (name: string, taken: ReadonlySet<string>, join = '_'): string => {
  if (!taken.has(name)) return name;
  let count = 2;
  while (taken.has(`${name}${join}${count}`)) count += 1;
  return `${name}${join}${count}`;
};

/** What is left, in the word list's words ("$12.40 left", "85% left"), only when the provider said it. */
export function leftWords(usage: LoginUsage | undefined): string | undefined {
  const reading = usage?.provider;
  if (reading === undefined || reading.via !== 'endpoint') return undefined;
  const money = (amount: number, currency: string): string =>
    new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount);
  if (reading.balance !== undefined) return `${money(reading.balance.amount, reading.balance.currency)} left`;
  const key = reading.windows.find(window => window.unit === 'usd' && window.limit !== undefined);
  if (key?.limit !== undefined && key.used !== undefined)
    return `${money(Math.max(0, key.limit - key.used), 'USD')} left`;
  const used = reading.windows
    .filter(window => window.label !== 'tools')
    .flatMap(window => (window.usedPercent === undefined ? [] : [window.usedPercent]));
  return used.length === 0 ? undefined : `${Math.max(0, Math.round(100 - Math.max(...used)))}% left`;
}

async function changeLogin(client: Client, change: LoginChange): Promise<void> {
  const staged = LoginChangeViewSchema.parse(
    await client.call('POST /v1/logins/changes', { body: LoginChangeSchema.parse(change) }),
  );
  const outcome = LoginChangeOutcomeSchema.parse(
    await client.call('POST /v1/logins/changes/:changeId/apply', { params: { changeId: staged.id }, body: {} }),
  );
  if (outcome.outcome !== 'applied') throw new Error('The login could not be added. Try again.');
}

const presetsOf = async (client: Client): Promise<readonly ProviderPresetView[]> =>
  ProviderPresetCatalogSchema.parse(await client.call('GET /v1/logins/presets', { quiet: true })).presets;

const loginsOf = async (client: Client) =>
  LoginListSchema.parse(await client.call('GET /v1/logins', { quiet: true })).logins;

/** What the presets say their keys start with, for the paste. Nothing is sent anywhere to find out. */
export const readPrefixes = async (client: Client): Promise<readonly KeyPrefixes[]> =>
  (await presetsOf(client)).map(preset => ({ id: preset.id, keyPrefixes: preset.detect?.keyPrefixes ?? [] }));

/** What a try made on the machine, by name. */
export interface Made {
  readonly login?: string | undefined;
  readonly secret?: string | undefined;
  readonly flow?: string | undefined;
  readonly ferret?: string | undefined;
  /** The start that was asked for, and the proof that it was ours: how its ferret is found when the answer was lost. */
  readonly start?: { readonly requestId: string; readonly payload: string } | undefined;
}
const secretsOf = async (client: Client): Promise<readonly string[]> =>
  SecretNamesSchema.parse(await client.call('GET /v1/secrets')).secrets.map(item => item.name);

const codeOf = (cause: unknown): unknown => (cause as { readonly code?: unknown } | null)?.code;
const statusOf = (cause: unknown): unknown => (cause as { readonly status?: unknown } | null)?.status;
/** The one ferret a try started: by its id, or by the start whose answer never came. Any other ferret is somebody's own. */
async function ferretOf(client: Client, made: Made): Promise<string | undefined> {
  if (made.ferret !== undefined || made.start === undefined) return made.ferret;
  const { requestId, payload } = made.start;
  try {
    const found = await client.call('GET /v1/ferrets/by-request/:requestId', {
      params: { requestId },
      query: { payload },
      quiet: true,
    });
    return StartedSchema.parse(found).id;
  } catch (cause) {
    if (statusOf(cause) === 404) return undefined;
    throw cause;
  }
}

/**
 * Takes away what a try made; what is gone already counts as taken away. False when the machine could not do it now (it did not answer, or it
 * refused): nothing is taken for gone that was not seen to be. `own`: ferrets of other tries that are still to be ended.
 * 'stays': the machine wants a passkey for the login (it was restarted since, or an hour is over) and got none; the login and its key both
 * stay, never one without the other.
 */
export async function undo(client: Client, made: Made, own: readonly string[] = []): Promise<boolean | 'stays'> {
  try {
    if (made.flow !== undefined)
      await client
        .call('DELETE /v1/logins/sign-in/:flowId', { params: { flowId: made.flow } })
        .catch((cause: unknown) => {
          // Only a sign-in the machine no longer knows has ended by itself.
          if (codeOf(cause) !== 'fleet_login_unknown') throw cause;
        });
    const ferret = await ferretOf(client, made);
    if (ferret !== undefined)
      await client.call('POST /v1/ferrets/:ferretId/stop', { params: { ferretId: ferret }, body: {} });
    if (made.login !== undefined) {
      const others = FerretsSchema.parse(await client.call('GET /v1/ferrets', { quiet: true })).filter(
        other => other.id !== ferret && other.login === made.login && other.state !== 'stopped',
      );
      if (others.some(other => own.includes(other.id))) return false;
      // The person already works with this login somewhere else: it is theirs now, and so is its key.
      if (others.length > 0) return true;
      // The key goes only once its login is gone: a login left without its key could not even say why.
      if ((await loginsOf(client)).some(login => login.id === made.login))
        try {
          await changeLogin(client, { kind: 'login.remove', id: made.login });
        } catch (cause) {
          // Only this passkey: one that is asked for the key below finds the login already gone.
          if (codeOf(cause) === 'grant_step_up_required') return 'stays';
          throw cause;
        }
    }
    if (made.secret !== undefined && (await secretsOf(client)).includes(made.secret))
      await client.call('DELETE /v1/secrets/:name', { params: { name: made.secret } });
    return true;
  } catch {
    return false;
  }
}

/**
 * Files the key, makes its login for one tool and asks the provider about it. Never throws; never says the key. `making` hears the two
 * NAMES before anything is written, so a reload in the middle can still take away what was made.
 */
export async function takeKey(
  client: Client,
  have: Have,
  tool: ExpressTool,
  key: string,
  making: (names: Made) => void = () => undefined,
  /** Plain variables the person gave themselves (a cloud's region), over the preset's own. */
  given: Readonly<Record<string, string>> = {},
): Promise<KeyAnswer> {
  let secret: string | undefined;
  let login: string | undefined;
  try {
    const [presets, logins, held] = await Promise.all([presetsOf(client), loginsOf(client), secretsOf(client)]);
    const preset = presets.find(candidate => candidate.id === have.preset);
    const variable = preset?.variables.find(item => item.kind === 'secret' && item.harnesses.includes(tool));
    if (preset === undefined || variable === undefined)
      return { kind: 'failed', words: `This computer cannot use a ${have.keyOf} key in ${toolName(tool)}.` };
    const name = freeName(variable.secret ?? variable.name, new Set(held));
    const id = freeName(have.id, new Set(logins.map(item => item.id)), '-');
    making({ login: id, secret: name });
    // Named before the write: a write whose answer was lost is taken away like any other.
    secret = name;
    await client.call('POST /v1/secrets', { body: { name, value: key } });
    login = id;
    await changeLogin(client, {
      kind: 'login.add',
      id,
      harness: tool,
      halves: [tool],
      store: 'environment',
      preset: preset.id,
      env: { ...loginEnvironment(preset, tool, name), ...given },
    });
    const test = LoginTestResultSchema.parse(
      await client.call('POST /v1/logins/:loginId/test', { params: { loginId: id }, body: {} }),
    );
    // A provider with no free check is not a bad key: the first answer is the check then, and nobody says it works before.
    if (test.code === 'not_testable' || test.code === 'consent_required')
      return { kind: 'unchecked', login: id, secret: name };
    if (!test.ok) {
      await undo(client, { login, secret });
      return test.code === 'rejected' || test.code === 'malformed'
        ? { kind: 'refused' }
        : { kind: 'failed', words: test.message };
    }
    const left = await loginsOf(client).then(
      list => leftWords(list.find(item => item.id === id)?.usage),
      () => undefined,
    );
    return { kind: 'works', login: id, secret: name, ...(left === undefined ? {} : { left }) };
  } catch (cause) {
    await undo(client, { login, secret });
    // A sentence that carries the key back is never shown, whoever wrote it.
    const words = wordsOf(cause);
    return { kind: 'failed', words: words.includes(key) ? NO_ANSWER : words };
  }
}

/**
 * Makes the login of a cloud that an AWS profile of this computer signs in: the profile is named and nothing of it is read or copied. There is
 * no free check, so it answers 'unchecked'. Never throws. `making` hears the name before anything is written.
 */
export async function takeProfile(
  client: Client,
  have: Have,
  tool: ExpressTool,
  { profile, region }: { readonly profile: string; readonly region: string },
  making: (names: Made) => void = () => undefined,
): Promise<
  { readonly kind: 'unchecked'; readonly login: string } | { readonly kind: 'failed'; readonly words: string }
> {
  let login: string | undefined;
  try {
    const [presets, logins] = await Promise.all([presetsOf(client), loginsOf(client)]);
    const preset = presets.find(candidate => candidate.id === have.cloud?.profilePreset);
    if (preset === undefined)
      return { kind: 'failed', words: `This computer cannot use ${have.name} in ${toolName(tool)}.` };
    const id = freeName(have.id, new Set(logins.map(item => item.id)), '-');
    making({ login: id });
    login = id;
    await changeLogin(client, {
      kind: 'login.add',
      id,
      harness: tool,
      halves: [tool],
      store: 'environment',
      preset: preset.id,
      env: { ...loginEnvironment(preset, tool, ''), AWS_REGION: region },
      cloudCredential: `aws-profile:${profile}`,
    });
    return { kind: 'unchecked', login: id };
  } catch (cause) {
    await undo(client, { login });
    return { kind: 'failed', words: wordsOf(cause) };
  }
}

/** Whether a tool is on this computer, as far as the machine's scan says. */
export const isInstalled = async (client: Client, tool: ExpressTool): Promise<boolean | undefined> => {
  const scan = SetupScanSchema.parse(await client.call('GET /v1/runtimes/setup/scan', { quiet: true }));
  return scan.tools.find(item => item.harness === tool)?.installed;
};

/** Installs the tool when it is not here. Resolves once the machine has found it; a failure is one sentence. */
export async function getTool(client: Client, tool: ExpressTool): Promise<void> {
  const scan = SetupScanSchema.parse(await client.call('GET /v1/runtimes/setup/scan', { quiet: true }));
  const found = scan.tools.find(item => item.harness === tool);
  if (found?.installed === true) return;
  if (found === undefined) throw new Error(`${toolName(tool)} cannot be installed on this computer.`);
  const result = ToolInstallResultSchema.parse(
    await client.call('POST /v1/runtimes/machine/tools/install', { body: { harnesses: [tool] } }),
  );
  const outcome = result.outcomes.find(item => item.harness === tool);
  if (outcome?.outcome === 'failed') throw new Error(`${toolName(tool)} was not installed. ${outcome.reason}`);
}

/**
 * A login of this tool is switched on and works already: the sign-in is not prepared for it. One the machine is just checking counts too:
 * it is looked at right after every sign-in, and a second sign-in beside a login that works is worse than a press.
 */
export const hasWorkingLogin = async (client: Client, tool: ExpressTool): Promise<boolean> =>
  (await loginsOf(client)).some(
    login => login.harness === tool && login.disabled === undefined && login.status.word !== 'needs_sign_in',
  );

/** Whether a saved login is there. THROWS while the machine is still checking it: nobody knows yet, which is not "not there". */
export async function isSaved(client: Client, id: string): Promise<boolean> {
  const login = (await loginsOf(client)).find(item => item.id === id);
  if (login?.status.word === 'checking')
    throw new Error('This computer is still checking that login. Try again in a moment.');
  return login !== undefined && login.status.word !== 'needs_sign_in';
}

/** Whether THIS login is signed in now: another one of the same tool that works is another plan. */
export const signedIn = async (client: Client, id: string): Promise<boolean> =>
  (await loginsOf(client)).some(
    login => login.id === id && (login.status.word === 'ready' || login.status.word === 'refresh_due'),
  );

/** A plan's sign-in as Express shows it: open one page, bring one thing back. */
export type SignIn =
  | {
      readonly kind: 'open';
      readonly flow: string;
      readonly login: string;
      readonly url: string;
      readonly rejected: boolean;
      /** When the daemon ends this sign-in (ms): it says so itself, this page only reads it. */
      readonly expiresAt: number | undefined;
    }
  | { readonly kind: 'signed-in'; readonly login: string }
  | { readonly kind: 'failed'; readonly words: string };

const endOf = (flow: HarnessLoginFlow): number | undefined => {
  const at = Date.parse(String(flow.expiresAt));
  return Number.isNaN(at) ? undefined : at;
};

function signInOf(flow: HarnessLoginFlow): SignIn | undefined {
  switch (flow.state) {
    case 'awaiting-code':
      return {
        kind: 'open',
        flow: flow.flowId,
        login: flow.loginId,
        url: flow.verificationUrl,
        rejected: flow.lastCode !== undefined,
        expiresAt: endOf(flow),
      };
    case 'awaiting-callback':
      return {
        kind: 'open',
        flow: flow.flowId,
        login: flow.loginId,
        url: flow.verificationUrl,
        rejected: false,
        expiresAt: endOf(flow),
      };
    case 'complete':
      return { kind: 'signed-in', login: flow.loginId };
    case 'failed':
      return { kind: 'failed', words: flow.reason };
    default:
      return undefined;
  }
}

/** Reads a sign-in until it has something for the person: a page to open, or its end. */
async function followSignIn(client: Client, first: HarnessLoginFlow, sent = false, everyMs = 700): Promise<SignIn> {
  // Once the code is sent, "waiting for a code" is only the moment before the tool answers, unless it says that code was refused.
  const read = (flow: HarnessLoginFlow): SignIn | undefined => {
    const now = signInOf(flow);
    return sent && now?.kind === 'open' && !now.rejected ? undefined : now;
  };
  const answer =
    read(first) ??
    (await until(
      async () =>
        read(
          HarnessLoginFlowSchema.parse(
            await client.call('GET /v1/logins/sign-in/:flowId', { params: { flowId: first.flowId }, quiet: true }),
          ),
        ),
      everyMs,
      60_000,
    ));
  return (
    answer ?? {
      kind: 'failed',
      words: sent ? 'The sign-in did not finish. Try again.' : 'The sign-in did not start. Try again.',
    }
  );
}

/** The login a plan signs in to: the empty one of that tool that is there, or a new one. `making` hears the name of a new one before it is made. */
export async function signInLogin(
  client: Client,
  tool: ExpressTool,
  making: (names: { readonly login: string } | { readonly into: string }) => void = () => undefined,
): Promise<string> {
  const logins = await loginsOf(client);
  const waiting = logins.find(
    login =>
      login.harness === tool &&
      login.disabled === undefined &&
      login.status.word === 'needs_sign_in' &&
      login.signIn.available,
  );
  const id =
    waiting?.id ?? freeName(tool === 'codex' ? 'chatgpt' : 'claude', new Set(logins.map(login => login.id)), '-');
  if (waiting !== undefined) {
    making({ into: id });
    return id;
  }
  making({ login: id });
  await changeLogin(client, { kind: 'login.add', id, harness: tool });
  return id;
}

/** Starts the plan's own sign-in on that login; `started` hears its id at once. */
export async function startSignIn(
  client: Client,
  tool: ExpressTool,
  id: string,
  started: (flow: string) => void = () => undefined,
  restart = false,
): Promise<SignIn> {
  // ChatGPT signs in with a link, as Settings does: a one-time code is refused by accounts that have it switched off.
  // `restart`: the sign-in that runs for this login ends and a new one starts over it (a link that ran out; Start over).
  const body = HarnessLoginStartRequestSchema.parse({
    loginId: id,
    ...(tool === 'codex' ? { method: 'link' } : {}),
    ...(restart ? { restart: true } : {}),
  });
  const flow = HarnessLoginFlowSchema.parse(await client.call('POST /v1/logins/sign-in', { body }));
  started(flow.flowId);
  return followSignIn(client, flow);
}

/** What the machine said to a code it did not take but still waits for: the sign-in goes on, so the page keeps field, link and login. */
type Refused = { readonly kind: 'refused'; readonly words: string };

/** Brings back the one thing the sign-in page gave (Claude's code, the address ChatGPT ended on). It is kept nowhere. */
export async function finishSignIn(
  client: Client,
  flow: string,
  code: string,
  everyMs?: number,
): Promise<SignIn | Refused> {
  const answer = HarnessLoginSubmissionSchema.parse(
    await client.call('POST /v1/logins/sign-in/:flowId', {
      params: { flowId: flow },
      body: HarnessLoginSubmitRequestSchema.parse({ code }),
    }),
  );
  if (answer.outcome === 'accepted') return followSignIn(client, answer.flow, true, everyMs);
  // A refused code or address leaves the sign-in waiting; a conflict or an unconfirmed one ends it.
  return answer.outcome === 'refused'
    ? { kind: 'refused', words: answer.reason }
    : { kind: 'failed', words: answer.reason };
}

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** Asks again until it answers something, or the time is over. */
async function until<T>(read: () => Promise<T | undefined>, everyMs: number, forMs: number): Promise<T | undefined> {
  const end = Date.now() + forMs;
  for (;;) {
    const answer = await read();
    if (answer !== undefined || Date.now() >= end) return answer;
    await pause(everyMs);
  }
}

/** The runtime this login makes for this tool, once it can start. */
const runtimeOf = async (client: Client, login: string, tool: ExpressTool) =>
  RuntimesSchema.parse(await client.call('GET /v1/runtimes', { quiet: true })).runtimes.find(
    runtime => runtime.credential.id === login && runtime.harness === tool && runtime.launch.available,
  );

/** Makes this runtime the machine's default when the default there is cannot start (or there is none). */
async function keepDefault(client: Client, name: string): Promise<void> {
  const machine = MachineViewSchema.parse(await client.call('GET /v1/runtimes/machine', { quiet: true }));
  if (machine.defaultRuntime === name) return;
  const runtimes = RuntimesSchema.parse(await client.call('GET /v1/runtimes', { quiet: true })).runtimes;
  if (runtimes.some(runtime => runtime.name === machine.defaultRuntime && runtime.launch.available)) return;
  const change = {
    kind: 'machine.settings' as const,
    defaultRuntime: name,
    browserPorts: machine.browserPorts,
    browserFirewallFailure: machine.browserFirewallFailure,
    autoResume: machine.autoResume,
  };
  const staged = StagedSchema.parse(
    await client.call('POST /v1/runtimes/proposals', { body: AccountChangeRequestSchema.parse({ change }) }),
  );
  await client.call('POST /v1/runtimes/proposals/:proposalId/apply', {
    params: { proposalId: staged.id },
    body: ProposalApplyRequestSchema.parse({}),
  });
}

/** The first project: the same folder the Advanced way makes. */
const PROJECT_FOLDER = 'my-first-ferret-project';
export const HELLO =
  'Say hello in one or two short sentences and ask what we should work on. Use no tools and change no files.';

async function projectFolder(client: Client): Promise<string> {
  const home = FolderSchema.parse(await client.call('GET /v1/projects/folders', {})).path;
  const path = `${home.replace(/\/$/u, '')}/${PROJECT_FOLDER}`;
  const register = async (body: object): Promise<string> =>
    ProjectSchema.parse(await client.call('POST /v1/projects', { body })).path;
  try {
    return await register({ kind: 'new-folder', path, initializeGit: true });
  } catch (cause) {
    return register({ kind: 'existing-folder', path }).catch(() => {
      throw cause;
    });
  }
}

export interface FirstAnswer {
  readonly ferret: string;
  readonly name: string | undefined;
  /** The runtime it answered on, by the name the Runtimes page shows and can change. */
  readonly runtime: string;
  readonly words: string;
}

/** The first ferret itself said it cannot go on: trying again needs a NEW ferret, where a lost connection finds the same one. */
export class FirstFerretFailed extends Error {}

const sha256 = async (text: string): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

/** How long the first words may take before Express says so: a cold start and a slow model, not a hang. */
const ANSWER_MS = 180_000;
/** How long each small thing after the answer may take. */
const AFTER_MS = 8_000;

const askedOf = async (client: Client, ferret: string): Promise<string | undefined> =>
  QuestionSchema.parse(
    await client.call('GET /v1/ferrets/:ferretId/question', { params: { ferretId: ferret }, quiet: true }),
  ).question?.text.trim();

/**
 * Starts the first ferret on the login and waits for its first words. `requestId` makes a repeat answer the same ferret; `noting` hears
 * of the start before it is asked for and of its ferret as soon as it is there, so a try that is given up can end exactly that one.
 */
export async function sayHello(
  client: Client,
  have: Have,
  tool: ExpressTool,
  login: string,
  requestId: string,
  noting: (made: Made) => void = () => undefined,
): Promise<FirstAnswer> {
  const runtime = await until(() => runtimeOf(client, login, tool), 500, 15_000);
  if (runtime === undefined)
    throw new Error(`${toolName(tool)} is here, but it cannot start with ${have.name} yet. Try again.`);
  const folder = await projectFolder(client);
  const body = { runtime: runtime.wrapper, folder, mode: 'interactive', prompt: HELLO };
  noting({ start: { requestId, payload: await sha256(startFingerprintText(JSON.stringify(body))) } });
  const ferret = StartedSchema.parse(
    await client.call('POST /v1/ferrets', { body, headers: { 'x-fy-request-id': requestId } }),
  ).id;
  noting({ ferret });
  const ferretNow = async () =>
    FerretSchema.parse(await client.call('GET /v1/ferrets/:ferretId', { params: { ferretId: ferret }, quiet: true }));
  const tooLong = `${have.name} did not answer within 3 minutes. It may be busy. Try again.`;
  const words = await until(
    async () => {
      // Its words count once its turn is over: what it says on the way ("I will read the task first") is not the answer.
      const { state } = await ferretNow();
      const { rows } = RowsSchema.parse(
        await client.call('GET /v1/ferrets/:ferretId/conversation-rows', {
          params: { ferretId: ferret },
          query: { max: '50' },
          quiet: true,
        }),
      );
      if (state !== 'idle' && state !== 'stopped') return undefined;
      const last = rows.filter(row => row.kind === 'assistant-text' || row.kind === 'error').at(-1);
      if (last?.kind === 'error')
        throw new FirstFerretFailed(`${have.name} answered with an error: ${last.text ?? ''}`);
      if (state === 'stopped')
        throw new FirstFerretFailed(`${toolName(tool)} stopped before ${have.name} answered. Try again.`);
      // A model may ask "what should we work on?" as a question of its own; that is an answer too, and the chat takes the reply.
      const said = last?.text?.trim() || (await askedOf(client, ferret));
      if (said === undefined || said === '') return undefined;
      const problem = answerProblem(have, said);
      if (problem !== undefined) throw new FirstFerretFailed(problem);
      return said;
    },
    1_000,
    ANSWER_MS,
  );
  if (words === undefined) throw new Error(tooLong);
  // Only a runtime that answered becomes the default. The answer is there: neither this nor the name may spoil it or hold it up.
  await runFor(client, AFTER_MS, line => keepDefault(line, runtime.name)).answer.catch(() => undefined);
  const name = await runFor(client, AFTER_MS, ferretNow).answer.then(
    now => now.name,
    () => undefined,
  );
  return { ferret, name, runtime: runtime.name, words };
}
