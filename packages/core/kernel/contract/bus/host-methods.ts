import type { JsonValue } from '@ferretry/std';
import type { BusApi } from './api.ts';

/**
 * The HOST API: what a hosted process (above all a code plugin) may ask the daemon to do. A process holds nothing
 * ambient, so every effect it has on the world is a call to one of these methods, over the same bus and with the
 * same rules (a caller-chosen request id, a deadline, errors as values).
 *
 * EACH CALL IS CHECKED AGAINST THE MANIFEST. `welcome` lists the host methods THIS process may call
 * (`WelcomeFrame.hostMethods`), from its owner's manifest and never more; inside a listed method the manifest still
 * narrows the arguments (`fetch`: declared hosts only, `spawn`: declared programs only, `secret.use`: declared secret
 * names only). A call outside the list, or outside the declaration, is answered with a refusal VALUE at call time —
 * `{ ok: false, error: { code: 'not-granted', … } }` — and never throws.
 *
 * Every method that changes something outside the process (`fetch`, `spawn`, `secret.use`, `events.emit`, `jobs.*`,
 * `state.mutate`) is `ledgered`: the host records the call's request id with its result in the OWNER's worker-db
 * `requests` row (CORE-6d), so a repeat after a crash or a reconnect answers the first result and nothing runs twice.
 * The host's handler returns the store's `LedgerReceipt`; the process never sees one and cannot make one.
 */
export const HOST_METHODS = [
  'fetch',
  'spawn',
  'secret.use',
  'config.read',
  'events.emit',
  'events.subscribe',
  'jobs.schedule',
  'jobs.cancel',
  'state.read',
  'state.mutate',
  'redaction.mask',
] as const;

export type HostMethodName = (typeof HOST_METHODS)[number];

/** One change to one of the owner's declared state files (`ProcessGrants.state`), as the owner's store defines it. */
export type StateOp = {
  /** The declared state name (`defineState`). */
  readonly state: string;
  /** The change itself, in the store's own vocabulary; the kernel reads it as opaque. */
  readonly change: JsonValue;
};

/** What `state.mutate` answers to the process: how many ops the store applied. The receipt stays with the host. */
export type StateMutateResult = {
  readonly applied: number;
};

/**
 * What `secret.use` answers: what the command DID. The secret's value never crosses (it goes into the child's
 * environment and nowhere else), so there is no field that could hold one, and `output` is masked by Vault before it
 * is sent.
 */
export type SecretUseResult = {
  readonly exitCode: number;
  readonly output: string;
};

/**
 * The limits of one `redaction.mask` request, ALL measured as the bytes that go on the wire (the JSON the bus sends, UTF-8):
 * `texts` is how many, `bytes` is the encoded `texts` array ({@link maskWireBytes}), and `answer` is the most the encoded
 * answer (`masked` and `partial` together, a marker may be longer than what it hides) may weigh, which keeps it inside one
 * 1 MiB response. A caller splits a batch to fit, and halves it on `too-large`; a single text that does not fit alone is not masked.
 */
export const REDACTION_MASK_LIMITS = { texts: 256, bytes: 256 * 1024, answer: 900 * 1024 } as const;

/** What a batch of texts weighs on the wire: its JSON encoding in UTF-8 (quotes, escapes and multi-byte characters all count). */
export const maskWireBytes = (texts: readonly string[]): number =>
  new TextEncoder().encode(JSON.stringify(texts)).length;

/**
 * What the host offers a process. The method named `state.mutate` is the ONLY way a process makes a ledgered write:
 * `peer.call(requestId, 'state.mutate', { ops })` runs `ops` in the owner's worker-db in ONE transaction together with
 * the call's own request id (the `requests` row), so a repeat answers the first result. The request id is the call's
 * id; there is no second one.
 */
export interface HostApi extends BusApi {
  readonly methods: {
    readonly fetch: {
      readonly request: {
        readonly url: string;
        readonly method: string;
        readonly headers?: { readonly [name: string]: string };
        readonly body?: string;
      };
      readonly response: { readonly status: number; readonly body: string };
      readonly effect: 'ledgered';
    };
    readonly spawn: {
      readonly request: { readonly program: string; readonly args: string[] };
      readonly response: { readonly exitCode: number; readonly output: string };
      readonly effect: 'ledgered';
    };
    readonly 'secret.use': {
      readonly request: { readonly secret: string; readonly program: string; readonly args: string[] };
      readonly response: SecretUseResult;
      readonly effect: 'ledgered';
    };
    readonly 'config.read': {
      readonly request: { readonly key: string };
      readonly response: JsonValue;
      readonly effect: 'none';
    };
    readonly 'events.emit': {
      readonly request: { readonly topic: string; readonly body: JsonValue };
      readonly response: null;
      readonly effect: 'ledgered';
    };
    readonly 'events.subscribe': {
      readonly request: { readonly topic: string };
      readonly response: null;
      readonly effect: 'none';
    };
    readonly 'jobs.schedule': {
      readonly request: { readonly job: string; readonly at: number; readonly body: JsonValue };
      readonly response: { readonly id: string };
      readonly effect: 'ledgered';
    };
    readonly 'jobs.cancel': {
      readonly request: { readonly id: string };
      readonly response: null;
      readonly effect: 'ledgered';
    };
    readonly 'state.read': {
      readonly request: { readonly state: string; readonly query: JsonValue };
      readonly response: JsonValue;
      readonly effect: 'none';
    };
    readonly 'state.mutate': {
      readonly request: { readonly ops: StateOp[] };
      readonly response: StateMutateResult;
      readonly effect: 'ledgered';
    };
    /**
     * The daemon masks text for a process that must never hold a secret in the clear (the Tail host, before it writes the tail
     * log): `texts` with every known secret replaced by its marker, and `partials` (the same texts with the last characters that
     * could still be the start of a longer secret held back). Same length and order as the request; the daemon keeps no copy.
     * `ferret` names whose redaction scope applies. It changes nothing in the daemon, so a repeat is simply asked again.
     */
    readonly 'redaction.mask': {
      readonly request: { readonly ferret: string; readonly texts: string[] };
      readonly response: { readonly masked: string[]; readonly partial: string[] };
      readonly effect: 'none';
    };
  };
  readonly events: Record<never, never>;
  readonly streams: Record<never, never>;
}
