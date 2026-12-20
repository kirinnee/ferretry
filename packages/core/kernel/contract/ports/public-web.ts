/** Only Registry may opt into credential-free reads from arbitrary public HTTPS origins. */
export const PUBLIC_WEB_PLUGINS = ['registry'] as const;

export interface PublicWebLimits {
  /** Shared across redirects; counted separately on the wire and after decompression. Maximum 8 MiB. */
  readonly maxBytes: number;
  /** Shared across redirects, including header names and framing. Maximum 64 KiB. */
  readonly maxHeaderBytes: number;
  /** One wall-clock deadline, including DNS, TLS, redirects and decompression. Maximum 30 seconds. */
  readonly timeoutMs: number;
  /** The only caller-controlled request header. */
  readonly accept?: string;
}

export interface PublicWebResponse {
  readonly url: string;
  readonly status: number;
  /** Response metadata only; cookies are discarded. Body bytes have already been decompressed. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/** GET only; HTTPS/443 only; no cookies, credentials, caller headers or private-network destinations. */
export interface PublicWebPort {
  get(url: string, limits: PublicWebLimits): Promise<PublicWebResponse>;
}
