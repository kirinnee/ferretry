/**
 * The five login kinds Logins adds to Ferrets' `logins:*` hook (§4.4): `anthropic` and `openai` are the harnesses' own
 * sign-ins; `api-key`, `proxy` and `endpoint` are environment logins made from a provider preset.
 *
 * **A kind never returns a value.** `env` hands back what the login file holds, which is `${secret:NAME}` references
 * (or plain, non-secret settings): a file that held a raw secret was refused when it was read, and this refuses it a
 * second time rather than trust that. `status` and `quota` are words and percentages. The daemon holds no token at all.
 */
import type {
  HarnessKey,
  LoginCredentialAnswer,
  LoginField,
  LoginKind,
  LoginQuota,
  LoginStatus,
  SignInFlow,
} from '@ferretry/core-ferrets/contract';
import type { Clock, SharedCredential } from '@ferretry/kernel/contract';
import { err, milliseconds, ok, type Result } from '@ferretry/std';
import type { LOGIN_KINDS, LoginFile, LoginView } from '../../contract/index.ts';
import type { HarnessLoginFlow } from '../../contract/index.ts';
import type { LaunchStore } from './credentials/credentials-service.ts';
import { byHarness, harnessKey, supportedKindOfKey, unsupportedHarnessSentence } from './shared/harness.ts';
import {
  ambiguousLoginSentence,
  credentialHarnessKeys,
  exclusiveVariable,
  loginOwner,
  SPENDER_TOOLS,
  variableOwner,
} from './shared/halves.ts';
import { KEY_TOOLS, keyToolEnv, keyToolOf } from './shared/key-tools.ts';
import { COPILOT_TOOL, isCopilotName } from './shared/copilot-half.ts';
import { OPENCODE_TOOL } from './shared/opencode-half.ts';
import {
  isOpencodeProviderVariable,
  keyToolAddressSentence,
  opencodeKeyAnswer,
  opencodeNativeEnv,
  standsAtPresetAddress,
} from '../../contract/opencode-provider.ts';
import {
  halfOfHarness,
  restingHalfSentence,
  restingHalves,
  withoutRestingHalves,
} from '../../contract/resting-halves.ts';
import {
  ANTHROPIC_SUBSCRIPTION_SENTENCE,
  ferretryHarnessKeys,
  FERRETRY_KEYS,
  isFerretryKey,
  OPENAI_SUBSCRIPTION_SENTENCE,
} from './provider-plan/index.ts';
import { looksLikeRawSecret } from '../../contract/secret-shape.ts';

type KindKey = (typeof LOGIN_KINDS)[number];

/**
 * The one sentence for a sign-in file the kernel will not share because it is not a plain file with one name: it says what
 * to remove or redo, and names no path (the owner already sees the login).
 */
export function notPlainFileSentence(login: string): string {
  return `the sign-in file of the login ${login} is not a plain file with a single name (another link to it exists, or it is itself a link); remove the extra link, or sign the login out and in again from Logins, then start the ferret again`;
}

/** What the kinds need of the rest of this half. */
export interface LoginKindDeps {
  readonly clock: Pick<Clock, 'sleep'>;
  readonly files: () => ReadonlyMap<string, LoginFile>;
  /** The own accounts of the tools that sign in by themselves (`contract/tool-logins.ts`). Absent: this build has none. */
  readonly toolLogins?: {
    has(id: string): boolean;
    credential(id: string, harness: string): Promise<LoginCredentialAnswer>;
  };
  view(id: string): Promise<LoginView | undefined>;
  check(id: string): Promise<LoginView>;
  startSignIn(id: string): Promise<HarnessLoginFlow>;
  signInStatus(flowId: string): Promise<HarnessLoginFlow>;
  /** Why this login's sign-in FILE cannot be handed to a harness (not owned, no tokens), in one sentence; `undefined` when it can. */
  credentialProblem(id: string): Promise<string | undefined>;
  /**
   * The kernel's shared credential for this login's sign-in file; `'not_own'` when the file is not a plain file with one
   * name (something is linked to it, or it is a link); `undefined` when it could not be shared. Never renews.
   */
  shareCredential(id: string): Promise<SharedCredential | 'not_own' | undefined>;
  /**
   * How this login's store takes part in a launch: for a Ferretry-kept Claude login the one secure-storage variable
   * (naming its store directory) and whether the store NOW holds material that can be launched with; for a host-kept
   * one the empty selector (v4), read nowhere; nothing for any other.
   */
  launchStore(id: string): Promise<LaunchStore>;
  /** The two account ids a Claude login's own account file records, when it records both (`LoginKind.account`). */
  accountIds?(id: string): Promise<{ readonly accountUuid: string; readonly organizationUuid: string } | undefined>;
  /** The login health job's hint door: reads this login's file soon (single flight, 30 s floor). The hint decides nothing. */
  hintEnded?(id: string): void;
  /**
   * A Codex start's claim on the login's sign-in file: waits (at most 40 s) for a health refresh already running on it, then
   * marks the start in progress so no refresh begins until the returned release runs. Rejects (`LaunchWaitTimeout`) when the
   * refresh is still running at the end of the wait: the start is refused. Absent: no refresh job exists.
   */
  holdLaunch?(id: string): Promise<() => void>;
}

/**
 * The variable a token login's `${secret:NAME}` reference is handed to the launch under. The Claude Code launch
 * (`claude-code/daemon/lib/harness/launch.ts`) reads it from ITS OWN environment, opens a pipe, unsets it and execs claude
 * with the pipe as `CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR`: the two files agree on this one name (each pins it in a test).
 */
export const CLAUDE_TOKEN_HANDOFF_ENV = 'CLAUDE_FY_TOKEN_HANDOFF';

/** Presets whose login is an endpoint behind another company's gateway (a proxy), not the provider's own key. */
const PROXY_PRESETS: ReadonlySet<string> = new Set(['litellm', 'custom-gateway', 'vercel-ai-gateway', 'openrouter']);

/** Which kind a login file is. A sign-in is its harness's; an environment login is a key, a proxy or an endpoint. */
export function kindOf(file: LoginFile): KindKey {
  // A Claude 1-year token login is a Claude SUBSCRIPTION login that lives in the Vault, not a key or an endpoint.
  if (file.token !== undefined && file.provider === 'anthropic') return 'anthropic';
  if (file.store !== 'environment')
    return byHarness(file.harness, { claude: () => 'anthropic', codex: () => 'openai' });
  if (file.preset !== undefined && PROXY_PRESETS.has(file.preset)) return 'proxy';
  if (file.preset !== undefined && file.preset.endsWith('api-key')) return 'api-key';
  return 'endpoint';
}

const KEY_FIELD: LoginField = { id: 'api-key', label: 'API key', secret: true };
const URL_FIELD: LoginField = { id: 'base-url', label: 'Base URL', secret: false };

const FIELDS: Readonly<Record<KindKey, readonly LoginField[]>> = {
  anthropic: [],
  openai: [],
  'api-key': [KEY_FIELD],
  proxy: [URL_FIELD, KEY_FIELD],
  endpoint: [URL_FIELD, KEY_FIELD],
};

const HARNESSES: Readonly<Record<KindKey, readonly HarnessKey[]>> = {
  anthropic: [harnessKey('claude')],
  openai: [harnessKey('codex')],
  'api-key': [
    harnessKey('claude'),
    harnessKey('codex'),
    'opencode',
    ...FERRETRY_KEYS,
    ...SPENDER_TOOLS,
    ...KEY_TOOLS.map(item => item.tool),
  ],
  proxy: [harnessKey('claude'), harnessKey('codex'), 'opencode', ...FERRETRY_KEYS, COPILOT_TOOL],
  endpoint: [
    harnessKey('claude'),
    harnessKey('codex'),
    'opencode',
    ...FERRETRY_KEYS,
    ...KEY_TOOLS.map(item => item.tool),
    COPILOT_TOOL,
  ],
};

/** The registered tools beyond Claude Code and Codex that spend an API-key login. */
const OTHER_TOOLS: readonly string[] = [
  'opencode',
  ...FERRETRY_KEYS,
  ...SPENDER_TOOLS,
  ...KEY_TOOLS.map(item => item.tool),
];

/** Whether the login can be spent by `harness`: a tool its own halves name, or the built-in agent when the login can be planned. */
const spendableBy = (file: Parameters<typeof credentialHarnessKeys>[0], harness: string): boolean =>
  [...credentialHarnessKeys(file), ...ferretryHarnessKeys(file)].includes(harness);

const POLL_MS = 250;
const POLLS = 20;

function statusOf(view: LoginView): LoginStatus {
  const { word, explanation } = view.status;
  if (word === 'needs_sign_in') return { state: 'signed-out', sentence: explanation };
  return { state: 'signed-in' };
}

function quotaOf(view: LoginView): LoginQuota | undefined {
  const five = view.usage.fiveHour;
  const week = view.usage.weekly;
  if (five.usedPercent === undefined && week.usedPercent === undefined) return undefined;
  const resetsAt = five.resetsAt ?? week.resetsAt;
  return {
    ...(five.usedPercent === undefined ? {} : { fiveHourPercent: five.usedPercent }),
    ...(week.usedPercent === undefined ? {} : { weeklyPercent: week.usedPercent }),
    ...(resetsAt === undefined ? {} : { resetsAt }),
  };
}

function flowOf(flow: HarnessLoginFlow): SignInFlow | undefined {
  if (flow.state === 'complete') return { kind: 'done' };
  if (flow.state === 'awaiting-code' || flow.state === 'awaiting-callback') {
    return { kind: 'browser', url: flow.verificationUrl };
  }
  if (flow.state === 'awaiting-approval') {
    return { kind: 'device-code', url: flow.verificationUrl, code: flow.userCode };
  }
  if (flow.state === 'failed') throw new Error(flow.reason);
  return undefined;
}

/**
 * The `api-key` kind, which also holds the OWN ACCOUNTS of the tools that sign in by themselves. Such an account hands a launch the one file
 * its tool keeps the sign-in in, for that tool alone, and nothing else: no variable, no key, no quota.
 */
function withToolLogins(kind: LoginKind, own: LoginKindDeps['toolLogins']): LoginKind {
  if (own === undefined) return kind;
  return {
    ...kind,
    holds: login => kind.holds(login) || own.has(login),
    signIn: async login => {
      if (own.has(login)) throw new Error(`the account ${login} is signed in from Settings, Logins`);
      return await kind.signIn(login);
    },
    // Whether it is signed in is the tool's own to say, and its start asks it.
    status: async login => (own.has(login) ? { state: 'signed-in' } : await kind.status(login)),
    quota: async login => (own.has(login) ? undefined : await kind.quota?.(login)),
    env: async (login, harness) => (own.has(login) ? {} : await kind.env(login, harness)),
    credential: async (login, harness) => (own.has(login) ? await own.credential(login, harness) : { kind: 'none' }),
  };
}

export function loginKinds(deps: LoginKindDeps): Readonly<Record<KindKey, LoginKind>> {
  const known = (login: string, kind: KindKey): LoginFile => {
    const file = deps.files().get(login);
    if (file === undefined || kindOf(file) !== kind) throw new Error(`there is no ${kind} login named ${login}`);
    return file;
  };
  const viewOf = async (login: string, kind: KindKey): Promise<LoginView> => {
    known(login, kind);
    const view = await deps.view(login);
    if (view === undefined) throw new Error(`there is no ${kind} login named ${login}`);
    return view;
  };

  /**
   * Claude's launch variable for a sign-in, or why none can be given. Claude's store is a file under the store directory
   * on Linux and a keychain item hashed from that same directory on macOS, so the one variable selects it on both, and
   * the launch keeps the real HOME (the macOS keychain search list is found through it).
   *
   * A Ferretry-kept sign-in that is not there refuses the start instead of launching a pane that would sit signed out,
   * and so does one whose material is not usable NOW. The latter is judged from the local store, never from the
   * displayed status (which keeps its last-known state when the material cannot be read), with a fixed sentence that
   * quotes nothing. A host-kept sign-in is admitted with the EMPTY selector and is not read, as in v4: the real HOME
   * is kept, so Claude selects the person's own default store, which this build has no authority to look into.
   */
  const claudeLaunch = async (
    login: string,
    harness: HarnessKey,
  ): Promise<Result<Readonly<Record<string, string>>, string>> => {
    // Only Claude's sign-in reaches a ferret as environment; Codex reads a file instead, and any other harness is refused.
    switch (supportedKindOfKey(harness)) {
      case 'claude':
        break;
      case 'codex':
        return ok({});
      default:
        return err(isFerretryKey(harness) ? ANTHROPIC_SUBSCRIPTION_SENTENCE : unsupportedHarnessSentence(harness));
    }
    // A token login's token is a Vault secret the launch moves into a pipe: the reference leaves here, never the value.
    const token = deps.files().get(login)?.token;
    if (token !== undefined) return ok({ [CLAUDE_TOKEN_HANDOFF_ENV]: token });
    const view = await viewOf(login, 'anthropic');
    const store = await deps.launchStore(login);
    if (store.kind === 'host') return ok(store.variables);
    const status = statusOf(view);
    if (status.state !== 'signed-in')
      return err(`the login ${login} is not signed in (${status.sentence}), so the ferret was not started`);
    if (store.kind === 'owned' && !store.usable)
      return err(`the login ${login} has sign-in material this build cannot use, so the ferret was not started`);
    return ok(store.kind === 'owned' ? store.variables : {});
  };

  const make = (key: KindKey): LoginKind => ({
    key,
    fields: FIELDS[key],
    harnesses: HARNESSES[key],
    holds(login) {
      const file = deps.files().get(login);
      return file !== undefined && kindOf(file) === key;
    },
    async signIn(login) {
      const file = known(login, key);
      // A key, a proxy or an endpoint is a config file plus a Vault secret: there is nothing to sign in to.
      if (file.store === 'environment') return { kind: 'done' };
      let flow = await deps.startSignIn(login);
      for (let polled = 0; polled < POLLS; polled += 1) {
        const mapped = flowOf(flow);
        if (mapped !== undefined) return mapped;
        await deps.clock.sleep(milliseconds(POLL_MS));
        flow = await deps.signInStatus(flow.flowId);
      }
      throw new Error('the harness has not offered a sign-in yet; try again');
    },
    status: async login => statusOf(await viewOf(login, key)),
    ...(key === 'anthropic' || key === 'openai'
      ? { refresh: async (login: string) => statusOf(await deps.check(login)) }
      : {}),
    quota: async login => quotaOf(await viewOf(login, key)),
    ...(key === 'anthropic'
      ? {
          launchEnvironment: async (login: string, harness: HarnessKey) => {
            try {
              return await claudeLaunch(login, harness);
            } catch {
              return err(`the login ${login} could not be read, so the ferret was not started`);
            }
          },
          account: async (login: string, harness: HarnessKey) =>
            supportedKindOfKey(harness) === 'claude' ? await deps.accountIds?.(login) : undefined,
        }
      : {}),
    // Only a Codex sign-in is a FILE a harness reads. Claude's reaches a ferret as environment (`env`/launch environment).
    ...(key === 'openai'
      ? {
          credential: async (login: string, harness: HarnessKey): Promise<LoginCredentialAnswer> => {
            const unavailable = (sentence: string): LoginCredentialAnswer => ({ kind: 'unavailable', sentence });
            known(login, key);
            if (harness !== harnessKey('codex')) return unavailable(`the login ${login} is spent by Codex only`);
            let releaseLaunch: () => void;
            try {
              releaseLaunch = (await deps.holdLaunch?.(login)) ?? (() => undefined);
            } catch (error) {
              return unavailable(
                error instanceof Error
                  ? error.message
                  : `the login ${login} is being renewed, so the ferret was not started`,
              );
            }
            try {
              // The store and the file's state come first; the status word is the cached reading, renewed below only when due.
              const problem = await deps.credentialProblem(login);
              if (problem !== undefined) return unavailable(problem);
              let view = await viewOf(login, key);
              if (view.status.word === 'needs_sign_in')
                return unavailable(`the login ${login} needs signing in: ${view.status.explanation}`);
              // A launch is attended (a person started it), so a due token renews NOW, under the per-credential lock a
              // Check now shares, instead of costing the first turn the OAuth round trip. A renewal that cannot run is
              // never a reason to refuse: the harness renews its own file on first use, exactly as it would have.
              if (view.status.word === 'refresh_due') {
                try {
                  view = await deps.check(login);
                } catch {
                  /* the last reading stands; nothing of the failure is quoted */
                }
                // The provider refused the renewal: an agent started now would sit at a browser approval mid-session.
                if (view.status.word === 'needs_sign_in')
                  return unavailable(
                    `the login ${login} needs approval in a browser before a ferret can start on it: ${view.status.explanation}`,
                  );
              }
              const credential = await deps.shareCredential(login);
              if (credential === 'not_own') return unavailable(notPlainFileSentence(login));
              if (credential === undefined)
                return unavailable(`the sign-in file of the login ${login} could not be shared with Codex`);
              return { kind: 'file', credential };
            } finally {
              releaseLaunch();
            }
          },
        }
      : {}),
    hintEnded: (login: string): void => deps.hintEnded?.(login),
    async env(login, harness) {
      const file = known(login, key);
      const kind = supportedKindOfKey(file.harness);
      if (!OTHER_TOOLS.includes(harness) && supportedKindOfKey(harness) === undefined)
        throw new Error(unsupportedHarnessSentence(harness));
      if (kind !== undefined && loginOwner({ ...file, harness: kind }).kind === 'ambiguous')
        throw new Error(ambiguousLoginSentence(login));
      // The built-in agent spends API keys, proxies and endpoints only: a harness's own sign-in is that harness's.
      if (isFerretryKey(harness) && key === 'anthropic') throw new Error(ANTHROPIC_SUBSCRIPTION_SENTENCE);
      if (isFerretryKey(harness) && key === 'openai') throw new Error(OPENAI_SUBSCRIPTION_SENTENCE);
      if (harness === 'opencode' && key === 'anthropic')
        throw new Error('OpenCode refuses an Anthropic subscription; choose an API key or endpoint login');
      if (harness === 'opencode' && file.store !== 'environment')
        throw new Error('OpenCode accepts API-key and endpoint logins only');
      if (kind === undefined || !spendableBy({ ...file, harness: kind }, harness))
        throw new Error(`Login ${login} cannot be spent by ${harness}`);
      // A half nobody typed, at the maker beside another address, is not started and gets no key (`resting-halves.ts`).
      const wanted = halfOfHarness(harness);
      if (wanted !== undefined && restingHalves(file).includes(wanted))
        throw new Error(restingHalfSentence(file, wanted));
      // GitHub Copilot on the owner's own provider is handed its `copilot:` half alone: the provider variables, the key as a
      // reference, and nothing of the other halves. A login without that half falls through to the GitHub token route below.
      if (harness === COPILOT_TOOL && file.copilot !== undefined) {
        const own: Record<string, string> = {};
        for (const [name, value] of Object.entries(file.copilot.env)) {
          if (isCopilotName(name) && !looksLikeRawSecret(name, value)) own[name] = value;
        }
        return own;
      }
      // OpenCode on the owner's own provider is handed its `opencode:` half alone: the provider's variables and the key as a
      // reference, and nothing of the other halves. A login without that half keeps the shared variables it always had.
      if (harness === OPENCODE_TOOL && file.opencode !== undefined) {
        const own: Record<string, string> = {};
        // The one answer decides: a login at another address than its preset's gives the half out only when it is a key of its own.
        if (opencodeKeyAnswer(file).kind === 'key')
          for (const [name, value] of Object.entries(file.opencode.env)) {
            if (isOpencodeProviderVariable(name) && !looksLikeRawSecret(name, value)) own[name] = value;
          }
        return own;
      }
      // A tool of a shared provider key (dsh) is handed that one variable and nothing else of the login.
      // (The check above proved the login carries it, so the variable is there.)
      const keyTool = keyToolOf(harness);
      if (keyTool !== undefined) {
        if (!standsAtPresetAddress(file)) throw new Error(keyToolAddressSentence(file, harness));
        return keyToolEnv(file, keyTool) ?? {};
      }
      // The launch is refused for such a login (`75-launch`); nothing is handed out for it here either.
      if (harness === OPENCODE_TOOL && opencodeKeyAnswer(file).kind === 'other-address') return {};
      // The built-in agent is planned on a half that starts (`provider-plan`), and is given nothing of one that rests.
      const started = isFerretryKey(harness) ? withoutRestingHalves(file) : file;
      const half = OTHER_TOOLS.includes(harness)
        ? { env: { ...started.claude?.env, ...started.codex?.env } }
        : byHarness(harness, { claude: () => file.claude, codex: () => file.codex });
      const merged = { ...(file.env ?? {}), ...(half?.env ?? {}) };
      const out: Record<string, string> = {};
      for (const [name, value] of Object.entries(merged)) {
        // Only references and plain settings leave; a value that looks like a secret is dropped, not passed on.
        // An exclusive tool (Kiro, Copilot) is given its own key and nothing else, so no other provider's secret reference rides into it;
        // Claude Code, Codex and OpenCode keep the provider variables they share, minus the exclusive tools' keys.
        const own = exclusiveVariable(harness);
        if ((own === undefined ? variableOwner(name) === undefined : name === own) && !looksLikeRawSecret(name, value))
          out[name] = value;
      }
      // A login made before the `opencode:` half existed: its preset's one provider key, as the same opaque reference.
      if (harness === OPENCODE_TOOL) Object.assign(out, opencodeNativeEnv(file));
      return out;
    },
  });

  return {
    anthropic: make('anthropic'),
    openai: make('openai'),
    'api-key': withToolLogins(make('api-key'), deps.toolLogins),
    proxy: make('proxy'),
    endpoint: make('endpoint'),
  };
}
