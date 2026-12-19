import type { FerretId, LaunchOrigin, StartRequest } from '../../../contract/index.ts';

/**
 * WHAT A START'S `secureBrowser` REALLY IS: decided by the daemon, never by the request alone (docs/browser-mode.md, "Secure mode").
 *
 * Secure browser mode only ever narrows what a ferret can reach, so the three things that can turn it on are honoured and
 * nothing an AGENT says can turn it off:
 *
 * 1. a helper inherits it from its parent (the request's parent, or the authenticated agent that made the call, never a field
 *    of the options);
 * 2. the project's own default (Projects' `browser.secure`) applies to every ferret started in that project's folder;
 * 3. the start itself asks for it (`--secure-browser`).
 *
 * It is decided in ONE place, `FerretsService.start`, the admission every start passes (the HTTP route, a loop round, a board
 * Start, the Warden, the lessons miner, a pack build, a relocate import), so no caller can skip it and none needs a line of its own.
 *
 * The OWNER is the one caller who may start a ferret that is not secure where a parent or a project default says it should be: by naming
 * `secureBrowser: false` outright. The answer is persisted with the start options, so a Restart or revive repeats it and never
 * asks the project again.
 */
export interface SecureBrowserInputs {
  /** What the request's options said (absent: nothing). */
  readonly requested: boolean | undefined;
  /** The ferret this one is a helper of (its parent, or the agent that made the call) was itself started secure. */
  readonly parentSecure: boolean;
  /** The project holding the folder asks for secure browsing by default. */
  readonly projectDefault: boolean;
  /** An agent (not the owner) made the call. */
  readonly byAgent: boolean;
}

/** The value to persist: `true` or `false`, or `undefined` for "nothing was ever said" (the key is then left out). */
export function effectiveSecureBrowser(input: SecureBrowserInputs): boolean | undefined {
  if (input.requested === true) return true;
  if (input.byAgent) return input.parentSecure || input.projectDefault ? true : input.requested;
  return input.requested ?? (input.parentSecure || input.projectDefault ? true : undefined);
}

/** What the resolution reads from outside: the parent's stored options and the project's default. */
export interface SecureBrowserReaders {
  /** Whether this ferret was started secure (its persisted `secureBrowser`). */
  readonly secureFerret: (ferret: FerretId) => boolean;
  /** Whether the project holding `folder` asks for secure browsing by default. May throw; the start is then refused. */
  readonly projectDefault: (folder: string) => Promise<boolean>;
}

/**
 * The request a start really runs with: its `secureBrowser` replaced by the effective value (see the file header). The
 * parent is the request's own, or the agent origin's ferret; the project is asked for the folder and the work folder.
 * Nothing is asked of the project once the answer cannot change.
 */
export async function withEffectiveSecureBrowser(
  request: StartRequest,
  origin: LaunchOrigin,
  read: SecureBrowserReaders,
): Promise<StartRequest> {
  const requested = request.options?.secureBrowser;
  const byAgent = origin.kind === 'agent';
  const parent = request.parent ?? (origin.kind === 'agent' ? origin.ferret : undefined);
  const parentSecure = parent !== undefined && read.secureFerret(parent);
  // The owner naming false, or anyone naming true, is already the answer: the project cannot change it.
  const settled = requested === true || (!byAgent && requested === false) || parentSecure;
  const asked = settled ? [] : [request.folder, ...(request.workFolder === undefined ? [] : [request.workFolder])];
  const defaults = await Promise.all(asked.map(folder => read.projectDefault(folder)));
  const secure = effectiveSecureBrowser({
    requested,
    parentSecure,
    projectDefault: defaults.some(Boolean),
    byAgent,
  });
  if (secure === requested) return request;
  const { secureBrowser: _asked, ...others } = request.options ?? {};
  return { ...request, options: secure === undefined ? others : { ...others, secureBrowser: secure } };
}
