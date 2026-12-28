/** The seam to GitHub's HTTP: what the device flow and the account service ask, never how it is carried. */
import type { GitApiHeaders } from '../../contract/index.ts';

export interface GithubRequest {
  readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  readonly url: string;
  /** `Authorization` is set from `bearer`; nothing else secret goes in a header. */
  readonly bearer?: string;
  /** A conditional request: sent as `If-None-Match`. */
  readonly ifNoneMatch?: string;
  /** Sent as `application/x-www-form-urlencoded` when `form`, as JSON when `json`. */
  readonly form?: Readonly<Record<string, string>>;
  readonly json?: unknown;
  /**
   * Called once, with the status `api.github.com` answered, THE MOMENT the response headers arrive and before the body is
   * read: the sign-in's verdict is known then, so a body that breaks, stalls or finishes late can neither hide a 401 nor
   * let an older good answer close a newer one. Said in the order the answers ARRIVE, never the order their bodies end.
   */
  readonly onApiStatus?: (status: number) => void;
}
export interface GithubResponse {
  readonly status: number;
  /** Parsed body; `undefined` for an empty one (a 304, a 204), `null` when the text was not JSON. */
  readonly body: unknown;
  readonly headers: GitApiHeaders;
}
/** A job log: the logs endpoint (with the token) and the one redirect it answers (without). */
export interface GithubLogRequest {
  readonly url: string;
  readonly bearer: string;
  readonly maxBytes: number;
  /**
   * Called once, with what `api.github.com` itself answered to the token-carrying request, THE MOMENT it arrives and before
   * any redirected download starts: the only status that says anything about the sign-in. A download that then fails,
   * stalls or times out can neither hide nor outlive it.
   */
  readonly onApiStatus: (status: number) => void;
}
/** `log` is set only on a 200 (the tail of the text, cut when it was longer than `maxBytes`); another status is GitHub's own answer. */
export interface GithubLogResponse {
  /** What the log reader ends on: the blob host's answer after a redirect, or GitHub's own when there was none. */
  readonly status: number;
  readonly log?: {
    readonly text: string;
    readonly truncated: boolean;
    readonly totalBytes: number;
    readonly endMissing: boolean;
  };
}
/** One file at one commit, as raw bytes: `api.github.com` only, and no redirect is followed. */
export interface GithubFileRequest {
  readonly url: string;
  readonly bearer: string;
  readonly maxBytes: number;
  /** As `GithubRequest.onApiStatus`: said the moment the headers arrive. */
  readonly onApiStatus: (status: number) => void;
}
/** `bytes` is set only on a 200 whose body ended within `maxBytes`; a 200 without it was longer. */
export interface GithubFileResponse {
  readonly status: number;
  readonly bytes?: Uint8Array;
}
export interface GithubHttp {
  request(request: GithubRequest): Promise<GithubResponse>;
  fileBytes(request: GithubFileRequest): Promise<GithubFileResponse>;
  logText(request: GithubLogRequest): Promise<GithubLogResponse>;
}
