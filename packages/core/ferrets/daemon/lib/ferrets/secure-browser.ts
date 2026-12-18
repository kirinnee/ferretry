/**
 * WHAT A START'S `secureBrowser` REALLY IS: decided by the daemon, never by the request alone (docs/browser-mode.md, "Secure mode").
 *
 * Secure browser mode only ever narrows what a ferret can reach, so the three things that can turn it on are honoured and
 * nothing an AGENT says can turn it off:
 *
 * 1. a helper inherits it from the ferret that starts it (the authenticated caller, not a field of the request);
 * 2. the project's own default (Projects' `browser.secure`) applies to every ferret started in that project's folder;
 * 3. the start itself asks for it (`--secure-browser`).
 *
 * The OWNER is the one caller who may start a ferret that is not secure where a project default says it should be: by naming
 * `secureBrowser: false` outright. The answer is persisted with the start options, so a Restart or revive repeats it and never
 * asks the project again.
 */
export interface SecureBrowserInputs {
  /** What the request's options said (absent: nothing). */
  readonly requested: boolean | undefined;
  /** The calling ferret, when an agent made the call, was itself started secure. */
  readonly parentSecure: boolean;
  /** The project holding the folder asks for secure browsing by default. */
  readonly projectDefault: boolean;
  /** An agent (not the owner) made the call. */
  readonly byAgent: boolean;
}

/** The value to persist: `true` or `false`, or `undefined` for "nothing was ever said" (the key is then left out). */
export function effectiveSecureBrowser(input: SecureBrowserInputs): boolean | undefined {
  if (input.parentSecure || input.requested === true) return true;
  if (input.byAgent) return input.projectDefault ? true : input.requested;
  return input.requested ?? (input.projectDefault ? true : undefined);
}
