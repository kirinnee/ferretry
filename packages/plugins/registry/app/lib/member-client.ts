/**
 * A REQUEST CLIENT FOR ONE PUBLISHER, AS A REGISTRY MEMBER.
 *
 * A member session is a request session on the member route table (`/v1/shared/*`) and nothing else
 * (docs/relay-protocol.md §14 "Member sessions"). The surfaces call `request(path, schema, init)`; how the session
 * reaches the publisher (its own address, then whatever relays it published, then the discovered rendezvous) is a
 * carrier matter the shell's member transport answers (`member-transport.ts`).
 *
 * TWO REFUSALS ARE TOLD APART FROM EVERYTHING ELSE, because a person must never be left guessing:
 *
 * - `MemberRefusedError`: the publisher refused this KEY (`4403` on a new session, `401 unauthorized` on an
 *   open one). Nothing here deletes anything on it; the caller marks the subscription and asks the person.
 * - `MemberUnreachableError`: no carrier reached the publisher. The key may be perfectly good.
 *
 * Every other answer is the publisher's own, as a `DaemonCallError` whose `code` is the top-level `code` of
 * its `{ error, code }` body (`member_locked`, `member_registration_closed`, `share_other_member`, …).
 */

import type { z } from 'zod';

/** A refusal stops this key. Only a sealed 401 proves it; a 4403 close can also come from a carrier. */
export class MemberRefusedError extends Error {
  constructor(readonly proved = false) {
    super('the publisher no longer accepts this browser');
    this.name = 'MemberRefusedError';
  }
}

/** No carrier reached the publisher. Says nothing about the key. */
export class MemberUnreachableError extends Error {
  constructor(readonly tried: number) {
    super('no way of reaching the publisher answered');
    this.name = 'MemberUnreachableError';
  }
}

/** What a member surface calls. `request` has the registry surfaces' shape; `close` ends the session. */
export interface MemberClient {
  request<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T>;
  close(): void;
}
