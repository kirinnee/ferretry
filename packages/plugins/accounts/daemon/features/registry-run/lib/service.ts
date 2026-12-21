import {
  type AccountId,
  type AccountList,
  placeHosts,
  type SignInChain,
  type SignInSummary,
  type SignInTreeNode,
} from '../../../../contract/routes/index.ts';
import {
  DEFAULT_REGISTRY,
  type RegistryCredential,
  type RegistryRunRequest,
  type RegistryRunResult,
  type RegistryTool,
} from '../../../../contract/registry-run.ts';
import type { AccountSwitch } from '../../../../contract/wire.ts';
import type { JustInTimeVerdict } from '../../../lib/just-in-time/service.ts';
import type { SignInChoicePort } from '../../../lib/sign-in-context.ts';
import { pickSignIn } from '../../../lib/sign-in-tool/pick.ts';
import { dockerConfigText, helperScript, HELPER_NAME, npmrcText, npmTokenVariable, registryHostOf } from './files.ts';
import { refusedArgument } from './guard.ts';
import type { RunNonces } from './nonces.ts';

/**
 * `fy account run npm|docker` (W3-3a): the program gets its registry token from an api-key account, and nothing else does.
 *
 * ORDER: the arguments, then which account (a sign-in at the registry host on an API KEY account: a registry that is not
 * one of an account's sites finds none), then the account switch's verdict (Never refuses in words, Ask first raises ONE
 * just-in-time request per ferret, Use automatically is silent), then the token is read, and only then does anything run.
 *
 * USE, NEVER READ. The token is put in one child's environment (npm) or answered to one live nonce (docker). It is not in
 * the ferret's environment, a file, an argument, a log, an audit record or the answer: output is masked before it leaves.
 */

/** The program found and proven once; `verify` is asked again at the last moment before it runs. */
export interface RegistryProgram {
  readonly path: string;
  /** The `PATH` the program's own children search. */
  readonly searchPath: string;
  verify(): Promise<boolean>;
}

/** A private folder for one run. Everything in it goes with it. */
export interface RunFolder {
  readonly path: string;
  makeDirectory(rel: string, mode?: number): Promise<void>;
  writeFile(rel: string, data: string, mode?: number): Promise<void>;
  close(): Promise<void>;
}

export interface ChildOutcome {
  readonly outcome: 'exited' | 'timeout' | 'spawn_failed';
  readonly exitCode?: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
}

export interface RegistryRunDeps {
  readonly accounts: { listing(): Promise<Pick<AccountList, 'accounts' | 'signIns'>> };
  readonly choice: SignInChoicePort;
  readonly switchOf: (account: AccountId) => AccountSwitch;
  readonly need: (ferret: string, chain: SignInChain) => Promise<JustInTimeVerdict>;
  /** The account's token. Opened inside the use boundary, handed only to the child or the live nonce. */
  readonly token: (account: AccountId) => Promise<string>;
  readonly program: (tool: RegistryTool) => Promise<RegistryProgram | undefined>;
  readonly folder: () => Promise<RunFolder>;
  /** Starts the program; `started` is told its pid before it can ask for anything. */
  readonly spawn: (
    program: string,
    args: readonly string[],
    options: {
      readonly env: Readonly<Record<string, string>>;
      readonly cwd: string;
      readonly timeoutMs: number;
      readonly started: (pid: number) => void;
    },
  ) => Promise<ChildOutcome>;
  readonly nonces: RunNonces;
  /** The `fy` client the helper runs, proven by the kernel. Absent: docker cannot be offered. */
  readonly client: () => Promise<string | undefined>;
  /** Variables the daemon passes on as they are (a docker socket, the state home the helper finds the daemon by). */
  readonly passThrough: () => Readonly<Record<string, string>>;
  readonly mask: (text: string, token: string) => string;
  readonly audit: (entry: {
    readonly ferret: string;
    readonly account: string;
    readonly tool: RegistryTool;
    readonly registry: string;
    readonly outcome: 'succeeded' | 'failed';
  }) => Promise<void>;
}

const SAFE_ENV = /^(?:LANG|LC_[A-Z_]+|TZ|TERM|NO_COLOR)$/u;
const DEFAULT_TIMEOUT_MS = 120_000;

const refused = (why: string): RegistryRunResult => ({ status: 'refused', why });

/** One sign-in as a one-node chain, so the just-in-time grant asks about exactly this account at this registry. */
function chainOf(signIn: SignInSummary, label: string): SignInChain {
  const node: SignInTreeNode = {
    signIn: signIn.id,
    account: { id: signIn.account, label },
    place: signIn.place,
    signedIn: false,
  };
  return { profile: 'registry', root: signIn.id, target: signIn.id, nodes: [node], needs: [signIn.id] };
}

export class RegistryRunService {
  constructor(private readonly deps: RegistryRunDeps) {}

  async run(ferret: string, request: RegistryRunRequest): Promise<RegistryRunResult> {
    const registry = request.registry ?? DEFAULT_REGISTRY[request.tool];
    const bad = refusedArgument(request.tool, request.args);
    if (bad !== undefined)
      return refused(
        `${bad} is not allowed here: it changes which registry or settings the token is used with. Name the registry with --registry on fy account run, and ask the owner to log in or change settings.`,
      );
    const picked = await this.#pick(ferret, registry);
    if (!('signIn' in picked)) return picked;
    const { signIn, label } = picked;
    const verdict = await this.deps.need(ferret, chainOf(signIn, label));
    if (verdict.kind === 'refused') return refused(verdict.message);
    if (verdict.kind === 'unavailable') return refused(verdict.message);
    if (verdict.kind === 'asked')
      return {
        status: 'waiting',
        request: verdict.ask,
        why: 'The owner has a request open for this registry login. Call again after they answer.',
      };
    return await this.#ran(ferret, request, registry, signIn.account, label);
  }

  async #pick(ferret: string, registry: string): Promise<{ signIn: SignInSummary; label: string } | RegistryRunResult> {
    const list = await this.deps.accounts.listing();
    const apiKeys = new Set(list.accounts.filter(each => each.kind === 'api-key').map(each => each.id));
    const matched = list.signIns.filter(
      each => apiKeys.has(each.account) && each.place.kind === 'site' && placeHosts(each.place).includes(registry),
    );
    const picked = pickSignIn({
      key: registry,
      matched,
      list,
      context: await this.deps.choice.of(ferret),
      switchOf: this.deps.switchOf,
      place: registry,
    });
    if (!picked.ok) return refused(picked.why);
    return {
      signIn: picked.signIn,
      label: list.accounts.find(each => each.id === picked.signIn.account)?.label ?? picked.signIn.account,
    };
  }

  async #ran(
    ferret: string,
    request: RegistryRunRequest,
    registry: string,
    account: AccountId,
    label: string,
  ): Promise<RegistryRunResult> {
    const program = await this.deps.program(request.tool);
    if (program === undefined)
      return refused(`${request.tool} was not found in a trusted place on this machine, so nothing ran.`);
    const client = request.tool === 'docker' ? await this.deps.client() : '';
    if (client === undefined)
      return refused('The Ferretry client could not be proven, so docker cannot ask for its login. Nothing ran.');
    const token = await this.deps.token(account).catch(() => undefined);
    if (token === undefined) return refused(`${label} has no token saved. Ask the owner to add one.`);
    const folder = await this.deps.folder();
    let nonce: string | undefined;
    let succeeded = false;
    try {
      await folder.makeDirectory('home', 0o700);
      const env: Record<string, string> = { PATH: program.searchPath, HOME: `${folder.path}/home`, ...this.#locale() };
      if (request.tool === 'npm') {
        await folder.writeFile('npmrc', npmrcText(registry, npmTokenVariable(0)), 0o600);
        await folder.writeFile('global-npmrc', '', 0o600);
        env.NPM_CONFIG_USERCONFIG = `${folder.path}/npmrc`;
        env.NPM_CONFIG_GLOBALCONFIG = `${folder.path}/global-npmrc`;
        env[npmTokenVariable(0)] = token;
      } else {
        await folder.makeDirectory('docker', 0o700);
        await folder.makeDirectory('bin', 0o700);
        await folder.writeFile('docker/config.json', dockerConfigText(registry), 0o600);
        await folder.writeFile(`bin/${HELPER_NAME}`, helperScript(client as string), 0o700);
        nonce = this.deps.nonces.mint(registry, async () => token);
        Object.assign(env, this.deps.passThrough(), {
          DOCKER_CONFIG: `${folder.path}/docker`,
          PATH: `${folder.path}/bin:${program.searchPath}`,
          FY_REGISTRY_NONCE: nonce,
        });
      }
      if (!(await program.verify())) return refused(`${request.tool} changed after it was found, so nothing ran.`);
      const started = nonce;
      const outcome = await this.deps.spawn(program.path, request.args, {
        cwd: folder.path,
        env,
        timeoutMs: request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        started: pid => {
          if (started !== undefined) this.deps.nonces.bind(started, pid);
        },
      });
      succeeded = outcome.outcome === 'exited' && outcome.exitCode === 0;
      return {
        status: 'ran',
        outcome: outcome.outcome,
        ...(outcome.exitCode === undefined ? {} : { exitCode: outcome.exitCode }),
        stdout: this.deps.mask(outcome.stdout, token),
        stderr: this.deps.mask(outcome.stderr, token),
        truncated: outcome.truncated,
        account: label,
      };
    } finally {
      if (nonce !== undefined) this.deps.nonces.end(nonce);
      await folder.close().catch(() => undefined);
      await this.deps
        .audit({ ferret, account, tool: request.tool, registry, outcome: succeeded ? 'succeeded' : 'failed' })
        .catch(() => undefined);
    }
  }

  #locale(): Record<string, string> {
    return Object.fromEntries(Object.entries(this.deps.passThrough()).filter(([key]) => SAFE_ENV.test(key)));
  }

  /** The helper's `get`: docker's server URL and the run's nonce. A secret only for the live nonce of that registry. */
  async credential(nonce: string, serverUrl: string): Promise<RegistryCredential | undefined> {
    const host = registryHostOf(serverUrl);
    if (host === undefined) return undefined;
    const answer = await this.deps.nonces.answer(nonce, host);
    return answer.ok ? { ServerURL: serverUrl, Username: '<token>', Secret: answer.secret } : undefined;
  }
}
