/** Only these may opt into credential-free reads from arbitrary public HTTPS origins: Registry, and Loops for a page a ferret watches with no yes. */
export const PUBLIC_WEB_PLUGINS = ['registry', 'loops'] as const;

export interface PublicWebLimits {
  /** Payload and decoded limit, shared across hops; all HTTP plaintext is bounded by this + maxHeaderBytes. Maximum 8 MiB. */
  readonly maxBytes: number;
  /** Shared across redirects, including header names and framing. Maximum 64 KiB. */
  readonly maxHeaderBytes: number;
  /** One deadline including admission wait, DNS, TLS, redirects and decompression. Maximum 30 seconds. */
  readonly timeoutMs: number;
  /** The only caller-controlled request header. */
  readonly accept?: string;
  /** Optional exact DNS hosts for the first request and every redirect. Empty refuses all; at most 16 names. */
  readonly allowedHosts?: readonly string[];
}

/** All reads of this machine are taken just now: nothing was asked and nothing is wrong with the address, so try again later. */
export class PublicWebBusyError extends Error {}

export interface PublicWebResponse {
  readonly url: string;
  readonly status: number;
  /** Response metadata only; cookies are discarded. Body bytes have already been decompressed. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/** GET only; HTTPS/443 only; no credentials/private destinations. Per machine: 4 physical reads and 16 waiting. */
export interface PublicWebPort {
  get(url: string, limits: PublicWebLimits): Promise<PublicWebResponse>;
}
