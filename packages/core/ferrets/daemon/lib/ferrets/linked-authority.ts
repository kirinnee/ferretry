import { callerIsAgent } from './launch-origin.ts';

/**
 * THE AUTHORITY TO RUN A FERRET ON A LINKED MACHINE, which a start must hold and which no plugin can write.
 *
 * Starting code on another computer is a person's act. A request's `by` and an origin of `person` are CLAIMS: the plugin port
 * hands the service whatever its consumer says, so neither can carry this. The authority is an object this module made from an
 * admitted person's call and remembers by identity: a copy, a lookalike or a structured clone is not one, and the port never
 * forwards one (it refuses a start that names a machine before it reaches the service).
 */
export interface LinkedStartAuthority {
  readonly linkedStartAuthority: true;
}

type Standing = Parameters<typeof callerIsAgent>[0];

const minted = new WeakSet<object>();

/** The authority for this admitted call, or `undefined` when its credential is an agent's (a ferret, the Warden, the admin token with a ferret behind it). */
export function mintLinkedAuthority(call: Standing): LinkedStartAuthority | undefined {
  if (callerIsAgent(call)) return undefined;
  const authority: LinkedStartAuthority = Object.freeze({ linkedStartAuthority: true as const });
  minted.add(authority);
  return authority;
}

/** Whether this value is an authority THIS module minted. */
export const holdsLinkedAuthority = (value: unknown): value is LinkedStartAuthority =>
  typeof value === 'object' && value !== null && minted.has(value);
