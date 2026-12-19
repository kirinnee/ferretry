/**
 * The seams the ChatGPT sign-in needs and nothing that decides anything. The one rule every port is shaped around: a
 * token goes from the network straight into the Vault (access) or the sealed document (refresh, ID), and no port answers
 * a value to a caller that could show it to anybody. The only way back out is the launch environment, and the one
 * sanctioned renewal route.
 */
import type { AccountsFile } from '../../contract/index.ts';

export interface HttpRequest {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}
export interface HttpResponse {
  readonly status: number;
  /** At most the adapter's cap. Never logged, never put in an error message. */
  readonly text: string;
}
/** The network: never follows a redirect, bounded in time and size. A transport failure raises {@link Unreachable}. */
export interface Http {
  request(request: HttpRequest): Promise<HttpResponse>;
}
/** No HTTP answer at all; `reason` is a short code for the KIND of failure, never an address or a body. */
export class Unreachable extends Error {
  constructor(readonly reason: string) {
    super(`network error: ${reason}`);
    this.name = 'Unreachable';
  }
}

export interface Crypto {
  randomBytes(length: number): Uint8Array;
  sha256(text: string): Promise<Uint8Array>;
  uuid(): string;
}

export interface Clock {
  nowMs(): number;
}

/** `accounts.json`: facts that are not secret. DAMAGED IS NOT EMPTY: a document that will not read raises. */
export interface AccountStore {
  read(): Promise<AccountsFile>;
  /** Atomic read-modify-write. */
  update(fn: (current: AccountsFile) => AccountsFile): Promise<AccountsFile>;
}

/** The sealed document (refresh and ID tokens): opened by name, only to send to the issuer. */
export interface SealedTokens {
  put(name: string, value: string): Promise<void>;
  get(name: string): Promise<string | undefined>;
  remove(name: string): Promise<boolean>;
}

/** The Vault's management half for the ONE access token per login: write and remove by NAME; it cannot read. */
export interface AccessSecrets {
  put(name: string, value: string): Promise<void>;
  remove(name: string): Promise<boolean>;
  /** The reader behind the one sanctioned route (`MintedValueReader`); absent where the Vault does not offer it. */
  read?(name: string): Promise<string | undefined>;
}

/** Names and outcomes only, to the security log. */
/** Who the log says acted: the CALLER of the route (a device is named), never always "this computer". */
export interface AuditBy {
  readonly kind: 'host' | 'device' | 'warden' | 'anonymous' | 'connector';
  readonly deviceId?: string;
}

export interface AuditSink {
  record(entry: {
    readonly actor?: AuditBy;
    readonly event: string;
    readonly outcome: 'succeeded' | 'refused' | 'failed';
    readonly subject: string;
    readonly detail?: Readonly<Record<string, string | number | boolean>>;
  }): Promise<void>;
}

/** What a flow or a refresh says about the world, in words with no token in them. */
export interface Say {
  info(message: string, fields?: Readonly<Record<string, string | number | boolean>>): void;
  warn(message: string, fields?: Readonly<Record<string, string | number | boolean>>): void;
}
