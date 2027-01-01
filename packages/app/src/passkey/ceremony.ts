/**
 * THE BROWSER'S HALF OF A PASSKEY CEREMONY (`docs/design/zero-trust.md` B2).
 *
 * The browser performs the WebAuthn ceremony and the daemon verifies it. This module turns the
 * daemon's options (JSON, binary fields as base64url) into the `navigator.credentials` call, and the
 * credential that comes back into the JSON the daemon verifies. It decides nothing about trust: it
 * asks for user verification because the daemon refuses an assertion without UV, not because this
 * side could enforce it.
 *
 * It is pure over an injected {@link CredentialsPort} so every outcome — a credential, a dismissal,
 * a refusal by origin, a browser without passkeys — is a test rather than a hope.
 *
 * FAILURES ARE SENTENCES, AND THEY KEEP WHAT THE BROWSER SAID. A browser reports a dismissed prompt, a
 * timeout and "no passkey matched" as the same `NotAllowedError`, on purpose (telling them apart would
 * reveal which credentials exist), so `cancelled` covers all three honestly. But a browser also throws
 * that error when it never showed a prompt at all — a managed profile with passkeys switched off, an
 * automation authenticator that refuses every touch — and a sentence alone sent a person hunting for a
 * prompt that never appeared. So a thrown error's NAME and MESSAGE ride on the error
 * ({@link PasskeyCeremonyError.browser}) and end the sentence word for word. They are the browser's own
 * words about its own refusal and carry no challenge, credential or key.
 */

import { fromBase64Url } from '../session/session-transport.ts';
import { credentialFields } from './credential-bytes.ts';

/** The slice of `navigator.credentials` a ceremony needs. */
export interface CredentialsPort {
  create(options: CredentialCreationOptions): Promise<Credential | null>;
  get(options: CredentialRequestOptions): Promise<Credential | null>;
}

/** The daemon's registration options, as JSON (base64url strings). */
export interface RegistrationOptionsWire {
  challenge: string;
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: { type: 'public-key'; alg: number }[];
  timeout?: number;
  excludeCredentials?: { type: 'public-key'; id: string }[];
  /** Present when this device already holds a passkey: it must answer this assertion first. */
  confirm?: AssertionOptionsWire;
}

/** What goes back to the daemon after a registration. */
export interface RegistrationWire {
  credentialId: string;
  clientDataJSON: string;
  attestationObject: string;
  /** The assertion that answered the options' `confirm`, when they carried one. */
  confirmation?: AssertionWire;
}

/** The daemon's step-up options, as JSON (base64url strings). */
export interface AssertionOptionsWire {
  challenge: string;
  rpId: string;
  allowCredentials: { type: 'public-key'; id: string }[];
  timeout?: number;
}

/** What goes back to the daemon after a step-up. */
export interface AssertionWire {
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

type CeremonyKind = 'no-passkey' | 'cancelled' | 'unsupported' | 'insecure-origin' | 'failed' | 'unreadable';

/** What the browser said when it threw: the error's name and message, as it gave them. */
export interface BrowserSaid {
  readonly name: string;
  readonly message: string;
}

/**
 * A ceremony that did not produce a credential, by kind, with what the browser said when it threw.
 * Its message names the kind only; the sentence a person reads is {@link passkeySentence}, which
 * needs the app origin this module does not know.
 */
export class PasskeyCeremonyError extends Error {
  readonly kind: CeremonyKind;
  /** The thrown error's name and message; absent when nothing was thrown (a null result, no API). */
  readonly browser: BrowserSaid | undefined;

  constructor(kind: CeremonyKind, browser?: BrowserSaid) {
    super(`The passkey ceremony ended without a credential (${kind}).`);
    this.name = 'PasskeyCeremonyError';
    this.kind = kind;
    this.browser = browser;
  }
}

/**
 * The plain sentence for a failed ceremony at `origin`, the app's own origin, ending with what the
 * browser said when it threw (`browser`, from {@link PasskeyCeremonyError.browser}). EVERY kind ends with the
 * browser's own words, a cancelled check too: a phone has no console, and the same error is thrown when no prompt
 * ever appeared (owner, 2026-11-18). A cancelled check's first sentence is short and names no address.
 */
export function passkeySentence(kind: PasskeyCeremonyError['kind'], origin: string, browser?: BrowserSaid): string {
  const sentence = kindSentence(kind, origin);
  return browser === undefined ? sentence : `${sentence} The browser said: ${saidText(browser)}`;
}

/** `Name: message.`, or the name alone when the message is empty; always one closed sentence. */
function saidText(browser: BrowserSaid): string {
  const message = browser.message.trim();
  const said = message === '' ? browser.name : `${browser.name}: ${message}`;
  return /[.!?]$/u.test(said) ? said : `${said}.`;
}

function kindSentence(kind: CeremonyKind, origin: string): string {
  switch (kind) {
    case 'no-passkey':
      return `This copy of the app at ${origin} has no passkey for this machine. Add one from a device that already has access, or ask the owner to run \`fy passkey window <this device>\` at the machine.`;
    case 'cancelled':
      return 'The passkey check did not finish. Try again, or add a passkey from a device that already has access.';
    case 'unsupported':
      return `This browser cannot use passkeys at ${origin}. Update it, or use a device whose browser supports passkeys.`;
    case 'insecure-origin':
      return `The browser refused a passkey at ${origin}. Passkeys need a secure address (HTTPS or localhost) and work only at the address they were made on, so open the app at that address.`;
    case 'failed':
      return `The browser stopped the passkey at ${origin} before it finished.`;
    case 'unreadable':
      return `Your browser or passkey manager answered at ${origin}, but with a passkey this app cannot read, so it was never sent to the machine. If your passkey manager saved one for this site just now, delete it there, then try again.`;
  }
}

/**
 * Create a passkey for the daemon. `supported` is whether this browser has `PublicKeyCredential` at
 * all; it is a parameter so the absence is testable without patching a global.
 */
export async function createPasskey(
  port: CredentialsPort,
  options: RegistrationOptionsWire,
  supported: boolean = typeof PublicKeyCredential !== 'undefined',
  /** Ends the browser's sheet when it aborts (WebAuthn's own signal): the person left, nothing waits for this passkey. */
  signal?: AbortSignal,
): Promise<RegistrationWire> {
  if (!supported) throw new PasskeyCeremonyError('unsupported');
  const publicKey: PublicKeyCredentialCreationOptions = {
    challenge: binary(options.challenge),
    rp: { id: options.rp.id, name: options.rp.name },
    user: { id: binary(options.user.id), name: options.user.name, displayName: options.user.displayName },
    pubKeyCredParams: options.pubKeyCredParams.map(parameter => ({ type: parameter.type, alg: parameter.alg })),
    excludeCredentials: (options.excludeCredentials ?? []).map(descriptor),
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    attestation: 'none',
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
  };
  const fields = credentialFields(
    await passkeyCredential(() => port.create({ publicKey, ...(signal === undefined ? {} : { signal }) })),
    ['clientDataJSON', 'attestationObject'],
  );
  if (fields === undefined) throw new PasskeyCeremonyError('unreadable');
  return {
    credentialId: fields.rawId,
    clientDataJSON: fields.clientDataJSON,
    attestationObject: fields.attestationObject,
  };
}

/** How long the challenge of every step-up, unlock and join is. */
const CHALLENGE_BYTES = 32;

/**
 * Prove presence and verification with an existing passkey (the daemon's step-up).
 *
 * It signs what a daemon sends, and a daemon may be one this person does not trust with everything. So it signs a challenge of
 * exactly {@link CHALLENGE_BYTES} and no other: a signature that is meant for somebody else than the daemon (one the page makes up
 * itself and another computer checks) is asked for over a longer one, which can then never be had as an "unlock".
 */
export async function assertPasskey(
  port: CredentialsPort,
  options: AssertionOptionsWire,
  supported: boolean = typeof PublicKeyCredential !== 'undefined',
  /** Ends the browser's sheet when it aborts (WebAuthn's own signal): the person left, nothing waits for this assertion. */
  signal?: AbortSignal,
): Promise<AssertionWire> {
  // An empty list would let the browser offer ANY passkey for this origin, including one belonging
  // to another machine; the daemon would refuse it, after a prompt that could never have succeeded.
  if (options.allowCredentials.length === 0) throw new PasskeyCeremonyError('no-passkey');
  const challenge = binary(options.challenge);
  if (challenge.byteLength !== CHALLENGE_BYTES) throw new TypeError(UNREADABLE_OPTIONS);
  if (!supported) throw new PasskeyCeremonyError('unsupported');
  const publicKey: PublicKeyCredentialRequestOptions = {
    challenge,
    rpId: options.rpId,
    allowCredentials: options.allowCredentials.map(descriptor),
    userVerification: 'required',
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
  };
  const fields = credentialFields(
    await passkeyCredential(() => port.get({ publicKey, ...(signal === undefined ? {} : { signal }) })),
    ['clientDataJSON', 'authenticatorData', 'signature'],
  );
  if (fields === undefined) throw new PasskeyCeremonyError('unreadable');
  return {
    credentialId: fields.rawId,
    clientDataJSON: fields.clientDataJSON,
    authenticatorData: fields.authenticatorData,
    signature: fields.signature,
  };
}

/**
 * The credential the browser (or a passkey manager standing in for it) resolved with, or the error it threw as a
 * {@link PasskeyCeremonyError}. Its SHAPE is read by `credential-bytes.ts`, never assumed here.
 */
export async function passkeyCredential(run: () => Promise<Credential | null>): Promise<unknown> {
  let credential: Credential | null;
  try {
    credential = await run();
  } catch (error) {
    throw ceremonyError(error);
  }
  // A null result is the browser declining without an exception, which a person experiences as a dismissal.
  if (credential === null) throw new PasskeyCeremonyError('cancelled');
  return credential;
}

/**
 * A thrown ceremony error as a {@link PasskeyCeremonyError} that keeps the browser's name and message.
 * Every error the browser throws becomes one — an `InvalidStateError` (this authenticator already holds
 * a passkey for the device) or an `UnknownError` too, which used to reach a person as a bare message
 * with no name. A plain `Error` (named just "Error") is not a browser refusal but this page's own failure, and it is
 * passed on as it came, like a throw that is not an error at all.
 */
function ceremonyError(error: unknown): unknown {
  const said = browserSaid(error);
  if (said === undefined || said.name === 'Error') return error;
  if (said.name === 'NotAllowedError' || said.name === 'AbortError') {
    // The sentence a person reads ends with them too; here they are kept once more, for whoever looks at the console.
    console.warn(`ferretry: the passkey check ended: ${saidText(said)}`);
    return new PasskeyCeremonyError('cancelled', said);
  }
  if (said.name === 'SecurityError') return new PasskeyCeremonyError('insecure-origin', said);
  if (said.name === 'NotSupportedError') return new PasskeyCeremonyError('unsupported', said);
  return new PasskeyCeremonyError('failed', said);
}

/** The name and message of a thrown value, read structurally: a `DOMException` need not be an `Error` in every realm. */
function browserSaid(error: unknown): BrowserSaid | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { name, message } = error as { readonly name?: unknown; readonly message?: unknown };
  if (typeof name !== 'string' || name === '') return undefined;
  return { name, message: typeof message === 'string' ? message : '' };
}

function descriptor(credential: { type: 'public-key'; id: string }): PublicKeyCredentialDescriptor {
  return { type: credential.type, id: binary(credential.id) };
}

const UNREADABLE_OPTIONS = 'The machine sent passkey options this app cannot read.';

function binary(field: string): ArrayBuffer {
  const bytes = fromBase64Url(field);
  // The daemon wrote these fields; one that does not decode is a version skew, and the value itself
  // (a challenge or an id) is deliberately not repeated in the message.
  if (bytes === null) throw new TypeError(UNREADABLE_OPTIONS);
  return bytes.slice().buffer as ArrayBuffer;
}
