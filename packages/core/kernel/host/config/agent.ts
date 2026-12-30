/**
 * The agent's door to the configuration files (docs/config-files.md): `config_read`, `config_validate`, `config_write`
 * and the route `POST /v1/agent/config` that carries the same three calls. Today's `agentCall` / `agentTool`, onto the
 * kernel's config writer.
 *
 * - WHO is calling comes from the standing admission put on the call (the session credential names the ferret); no body
 *   field names one, and a caller that is not a ferret is refused.
 * - The owner's "What agents may control › Ferretry settings" switch is asked of the Ferrets-provided
 *   {@link AgentControlReader}; unbound, throwing, or off, the call is refused `403 agent_control_off`: it fails CLOSED.
 * - A write passes `confirmedLoosening: false`, no judge and `byAgent`: an edit that loosens is written and HELD for the
 *   owner, the tighter version in effect, and so is one that adds a `${secret:NAME}` reference (NN2: an agent is no more
 *   trusted than a plugin's own write). There is no confirm and no discard here: an agent never confirms its own edit.
 * - The files the door NAMES are today's reach and no more (`agent-reach.ts`): a person-only file (`gate.yaml`,
 *   `plugins.yaml`) or anything outside the list is refused on read, validate AND write, with today's words.
 * - A raw secret is refused by the writer like a file that does not parse, and no issue repeats the value; one in a
 *   YAML comment or tag counts (the check scans the raw text too). A read never returns the text of a file that holds
 *   one, parsed or not, and shows any other file with the values a credential marks cut to `‹hidden›`
 *   (`shown-text.ts`, CFG-LEAK-R); a write of a text that holds more `‹hidden›` than the file is refused.
 */
import type { AgentConfigAnswer, AgentConfigCall } from '../../contract/agent-config.ts';
import { type AgentControlReader, agentControlRefusal } from '../../contract/bound.ts';
import { ApiError, type ApiResponse, errorResponse } from '../../contract/http.ts';
import type { FerretId } from '../../contract/ids.ts';
import type { ConfigFileIssue, ConfigFilesWriter, ConfigTarget } from '../../contract/ports.ts';
import { AGENT_REACH_WORDS, agentMayName } from './agent-reach.ts';
import { checkConfigText, countProblems, MAX_CONFIG_ISSUES, moreIssues } from './check.ts';
import { type ConfigDeclaration, targetOfPath } from './claims.ts';
import { schemaFileName, schemaModeline } from './schemas.ts';
import { hiddenCountWords, shownConfigText, WITHHELD_WORDS } from './shown-text.ts';
import { type HeldRequests, safeSentence } from './held-requests.ts';
import type { ConfigStatus } from './service.ts';

/** What the agent's door reads. */
export interface AgentConfigSources {
  /** The writer over every declared file; absent: no config call can act. */
  writer(): ConfigFilesWriter | undefined;
  /** Ferrets' reader of the owner's switches, read live. Absent (unbound or failed): every call is refused. */
  control(): AgentControlReader | undefined;
  /** What every declared file stands at; absent: none can be listed. */
  status(): ConfigStatus | undefined;
  /** The home, absolute: the config directory is `<home>/config`. */
  readonly home: string;
  /** The binary's name, for the sentences that name a command. */
  readonly binary: string;
  /** An instant as an ISO string. */
  now(): string;
  /** The raiser of the owner's Requests for held edits; absent: the owner is not told by the daemon. */
  readonly held?: Pick<HeldRequests, 'writing' | 'live' | 'about' | 'beside'>;
}

const NOT_A_FILE =
  'not a Ferretry configuration file — name a file a plugin declares under config/ (fy config check lists them)';

const SESSION_CREDENTIAL_WORDS =
  'the config tools need the session credential Ferretry gives each agent session; run this from inside an agent session';

/**
 * Gate's refusal of a call to `POST /v1/agent/config`, in today's words where today's differed (round-2 m-c). Today's
 * door answered a call with NO credential `401 missing_capability` and the session-credential sentence; Gate answers
 * that `401 unauthorized`. Same status, same order: only the code and the words are today's again. Every other refusal
 * (a session mismatch, an unknown credential's 403, a carrier that is not privileged) is Gate's, unchanged.
 */
export function agentDoorRefusal(response: ApiResponse): ApiResponse {
  if (response.status !== 401) return response;
  let code: unknown;
  try {
    code = (JSON.parse(response.body) as { readonly code?: unknown } | null)?.code;
  } catch {
    return response;
  }
  return code === 'unauthorized' ? errorResponse(401, SESSION_CREDENTIAL_WORDS, 'missing_capability') : response;
}

/**
 * The ferret a call's standing names, or `undefined`. Read structurally because the kernel is a leaf: Gate's
 * `credential` is on the standing, and only a ferret's own token class names a ferret (the admin token with an actor
 * header does not: today's door took the session credential alone).
 */
export function ferretOfStanding(standing: object | undefined): FerretId | undefined {
  const credential = (
    standing as { readonly credential?: { readonly tokenClass?: unknown; readonly ferret?: unknown } }
  )?.credential;
  if (credential?.tokenClass !== 'ferret') return undefined;
  return typeof credential.ferret === 'string' && credential.ferret !== ''
    ? (credential.ferret as FerretId)
    : undefined;
}

const issuesOf = (issues: readonly ConfigFileIssue[]): NonNullable<AgentConfigAnswer['issues']> =>
  issues.map(issue => ({ ...issue }));

const plural = (count: number): string => `${String(count)} ${count === 1 ? 'problem' : 'problems'}`;

export interface AgentConfig {
  /** Refuses (throws) unless this call's ferret may use the config tools right now; answers the ferret. */
  authorize(standing: object | undefined): Promise<FerretId>;
  /** One call of a ferret already authorized (`ferret`: the one the credential named). Refusals of the FILE are answers. */
  act(call: AgentConfigCall, ferret?: FerretId): Promise<AgentConfigAnswer>;
  /** {@link AgentConfig.authorize}, then {@link AgentConfig.act}: refusals of the CALLER are errors, of the FILE answers. */
  run(call: AgentConfigCall, standing: object | undefined): Promise<AgentConfigAnswer>;
}

/** The to-do that asks the owner to look at a held change, as the whole command: `fy agenda add` takes an item as one file and nothing else. */
const lookAtHeld = (binary: string, path: string): string =>
  [
    `${binary} agenda add --file - <<'E'`,
    'type: todo',
    'newTopic: "Small questions"',
    'title: "Held config change"',
    'overview: [{label: "Now", text: "A change I made is held for you"}]',
    `now: ${JSON.stringify(`FILL IN: what you changed, what it loosens and why you need it, in 2 or 3 short sentences\n\nLook at the held change to ${path}.`)}`,
    `steps: [{id: look, text: ${JSON.stringify(`Confirm or discard ${path} in Settings › Files`)}}]`,
    'tabs: not-needed',
    'after: "I go on once you decided."',
    'E',
  ].join('\n');

export function agentConfig(sources: AgentConfigSources): AgentConfig {
  const writerOrFail = (): ConfigFilesWriter => {
    const writer = sources.writer();
    if (writer === undefined)
      throw new ApiError(
        503,
        'this daemon has no configuration writer, so no file can be read or changed',
        'unavailable',
      );
    return writer;
  };

  const resolve = (path: string): (ConfigTarget & { readonly path: string }) | undefined => {
    const declarations = sources.writer()?.declarations() as readonly ConfigDeclaration[] | undefined;
    const found = declarations === undefined ? undefined : targetOfPath(declarations, path);
    return found === undefined ? undefined : { ...found, path };
  };
  /** Whether this agent may name `path` at all: today's reach, and never a person-only file. */
  const reachable = (path: string): boolean => agentMayName(path) && resolve(path)?.def.personOnly !== true;
  const target = (path: string): ConfigTarget & { readonly path: string } => {
    // Today's refusal for a path outside the reach: the body schema's `400 invalid_request`, in today's words.
    if (!reachable(path))
      throw new ApiError(400, `the request body is invalid — path: ${AGENT_REACH_WORDS}`, 'invalid_request');
    return (
      resolve(path) ??
      ((): never => {
        throw new ApiError(400, `${NOT_A_FILE}: ${path}`, 'bad_request');
      })()
    );
  };

  const authorize: AgentConfig['authorize'] = async standing => {
    const ferret = ferretOfStanding(standing);
    if (ferret === undefined) throw new ApiError(403, SESSION_CREDENTIAL_WORDS, 'forbidden');
    let allowed = false;
    try {
      allowed = (await sources.control()?.allows(ferret, 'settings')) === true;
    } catch {
      // Nobody can say what the owner allows, so nothing is allowed.
    }
    if (!allowed) throw new ApiError(403, agentControlRefusal('settings'), 'agent_control_off');
    return ferret;
  };

  const listing = (): AgentConfigAnswer => {
    // Only the files this agent may name: the listing never shows a file the calls would refuse.
    const view = configStatusView(sources);
    const files = view.files.filter(file => reachable(file.path));
    const issues = view.issues.filter(issue => reachable(issue.path));
    const pending = view.pending.filter(held => reachable(held.path));
    const errors = countProblems(issues.filter(issue => issue.severity === 'error'));
    // Each file's problems are capped by its check; many files' together are capped here, the rest counted (a file's
    // own counting sentence among them) at the path of the first one left out, where `config_read` with it lists them.
    const left = issues.slice(MAX_CONFIG_ISSUES);
    const shown =
      left.length === 0
        ? issues
        : [...issues.slice(0, MAX_CONFIG_ISSUES), moreIssues(left[0]?.path ?? '', countProblems(left))];
    return {
      summary: `${String(files.length)} configuration files in ${view.directory}; ${String(errors)} with errors; ${String(pending.length)} waiting for the owner's confirmation.`,
      files,
      issues: shown,
    };
  };

  const read = async (path: string): Promise<AgentConfigAnswer> => {
    const found = target(path);
    const file = await writerOrFail().read(found);
    if (file === undefined) throw new ApiError(400, `${NOT_A_FILE}: ${path}`, 'bad_request');
    const state = file.status.state === 'invalid' ? 'invalid' : file.status.state === 'held' ? 'pending' : 'ok';
    // What a read shows is the kernel's one rule, the same one `GET /v1/config/file` answers by (`shown-text.ts`): a file
    // somebody hand-wrote a raw secret into, a text over the cap, or one no mask can prove safe is shown by its located
    // issues, never by its text; any other file is shown with the values a credential name or a token shape marks hidden.
    const shown = file.text === undefined ? undefined : shownConfigText(found.def, path, file.text, sources.binary);
    const note =
      shown?.kind === 'withheld'
        ? `; its text is not shown because ${WITHHELD_WORDS[shown.reason]}`
        : shown !== undefined && shown.hidden.length > 0
          ? `; ${hiddenCountWords(shown.hidden.length)}`
          : '';
    return {
      summary: file.exists
        ? `${file.path} (${state})${note}.`
        : `${file.path} does not exist yet; this is the starter a new one begins with.`,
      text:
        shown === undefined ? `${schemaModeline(found.def, file.path)}\n` : shown.kind === 'shown' ? shown.text : '',
      etag: file.etag,
      issues: issuesOf(file.issues ?? []),
    };
  };

  const validate = (path: string, text: string): AgentConfigAnswer => {
    const found = target(path);
    const checked = checkConfigText(found.def, path, text, sources.binary);
    if (checked.ok) return { summary: `${path} checks.`, issues: [] };
    // The issues list at most MAX_CONFIG_ISSUES and one sentence counting the rest: the count said is every one.
    const errors = countProblems(checked.issues.filter(issue => issue.severity === 'error'));
    return {
      summary: `${path} does not check: ${plural(errors)}. Fix each and validate again.`,
      issues: issuesOf(checked.issues),
    };
  };

  const write = async (
    path: string,
    text: string,
    etag: string | undefined,
    ferret: FerretId | undefined,
  ): Promise<AgentConfigAnswer> => {
    const found = target(path);
    // Who is writing comes from the credential; the held edit's etag binds the ferret to the Request the owner is shown.
    const settle = ferret === undefined ? undefined : sources.held?.writing({ ferret }, path);
    let outcome: Awaited<ReturnType<ConfigFilesWriter['write']>> | undefined;
    try {
      outcome = await writerOrFail().write(found, text, {
        // The agent never confirms: a loosening is written and HELD for the owner, and no judge is asked to claim a proof.
        // `byAgent`: a `${secret:NAME}` it adds is held too, and nothing can confirm that (NN2).
        confirmedLoosening: false,
        byAgent: true,
        ...(etag === undefined ? {} : { ifMatch: etag }),
      });
    } finally {
      settle?.(outcome?.kind === 'held' ? outcome.etag : undefined);
    }
    switch (outcome.kind) {
      case 'written':
        return { summary: `Wrote ${path}; it is in effect.`, etag: outcome.etag };
      case 'held': {
        const live = sources.held?.live() === true;
        const beside = live && ferret !== undefined ? await sources.held?.beside?.(ferret) : undefined;
        return {
          summary: live
            ? `Wrote ${path}, but it loosens what this machine allows (${outcome.sentences.join('; ')}), so it is held; the earlier version stays in effect until the owner decides. The owner has been asked to confirm it in Settings.${beside === undefined ? '' : ` ${beside}`}`
            : `Wrote ${path}, but it loosens what this machine allows (${outcome.sentences.join('; ')}), so it waits for the owner to confirm it; the earlier version stays in effect until then. Only the owner confirms it: in Settings › Files with a passkey, or with ${sources.binary} config confirm ${path} at the machine. Nothing you run confirms it, and the owner is not told by itself: ask them to look with a to-do, never an item whose answer reads as an approval (a sub-ferret tells its lead instead):\n${lookAtHeld(sources.binary, path)}`,
          etag: outcome.etag,
        };
      }
      case 'conflict':
        return { summary: `Nothing was written: ${path} changed since it was read; read it again and redo the edit.` };
      case 'refused': {
        if (outcome.reason === 'not_declared' || outcome.reason === 'bad_name')
          throw new ApiError(400, `${NOT_A_FILE}: ${path}`, 'bad_request');
        return {
          summary: `Nothing was written: ${path} does not check. Fix each issue and try again.`,
          issues: outcome.issues.map(issue => ({
            path: issue.path,
            ...(issue.line === undefined ? {} : { line: issue.line }),
            ...(issue.column === undefined ? {} : { column: issue.column }),
            severity: 'error' as const,
            message: issue.message,
            fix: issue.fix ?? 'fix the problem and save again',
          })),
        };
      }
    }
  };

  const act: AgentConfig['act'] = async (call, ferret) => {
    switch (call.tool) {
      case 'config.read':
        return call.path === undefined ? listing() : await read(call.path);
      case 'config.validate':
        return validate(call.path, call.text);
      case 'config.write':
        return await write(call.path, call.text, call.etag, ferret);
    }
  };

  return {
    authorize,
    act,
    run: async (call, standing) => {
      const ferret = await authorize(standing);
      return await act(call, ferret);
    },
  };
}

/** `GET /v1/config/status`: what is in effect and what is wrong, for every declared file (today's `ConfigStatusView`). */
export function configStatusView(sources: AgentConfigSources): {
  readonly directory: string;
  readonly files: NonNullable<AgentConfigAnswer['files']>;
  readonly issues: NonNullable<AgentConfigAnswer['issues']>;
  readonly pending: readonly {
    readonly path: string;
    readonly etag: string;
    readonly changes: readonly string[];
    /** Whether the held edit is the file's removal (never read from the etag: a removal's etag is not a fixed word). */
    readonly removal: boolean;
    /** The Request the owner was asked in, and one sentence on who made the edit (a ferret by callsign), when the daemon knows them. */
    readonly ask?: string;
    readonly madeByLine?: string;
    /** The edit is the person's own save and no ferret's (the Requests window opens at once where they pressed). */
    readonly ownSave?: boolean;
    /** The ferret that made it, by callsign (or short id). */
    readonly ferretName?: string;
    /** The session id of that ferret, so its chat can draw the card where it asked. */
    readonly ferret?: string;
    readonly alsoOwnSave?: boolean;
    readonly alsoOutside?: boolean;
    /** The daemon knows nothing else waited in the file when this edit was written (see held-requests.ts): only then is the line about No folded. */
    readonly alone?: boolean;
    /** The maker whose held files are asked about together with this one: one item, one touch. */
    readonly set?: string;
  }[];
  readonly checkedAt: string;
} {
  const status = sources.status();
  if (status === undefined)
    throw new ApiError(503, 'this daemon cannot list the configuration files right now', 'unavailable');
  const declarations = sources.writer()?.declarations() as readonly ConfigDeclaration[] | undefined;
  const files = status.files.flatMap(file => {
    const found = declarations === undefined ? undefined : targetOfPath(declarations, file.path);
    return found === undefined || file.state === 'absent'
      ? []
      : [{ path: file.path, kind: file.plugin, schema: schemaFileName(found.def), state: file.state }];
  });
  return {
    directory: `${sources.home}/config`,
    files,
    issues: issuesOf(status.issues),
    pending: status.held.map(held => ({
      path: held.path,
      etag: held.etag,
      removal: held.removal,
      // The page that carries Allow draws these: the same safety filter as the Request's text (nothing that looks like a credential),
      // but WHOLE, never cut.
      changes: held.sentences.map(safeSentence),
      ...sources.held?.about(held),
    })),
    checkedAt: sources.now(),
  };
}
