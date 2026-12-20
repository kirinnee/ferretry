import { definePort, defineState, type LinkOpen } from '@ferretry/kernel/contract';
import type {
  BuildHash,
  HelloFrame,
  HelloRefusalCode,
  HostPrincipal,
  WelcomeFrame,
} from '@ferretry/kernel/contract/bus';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { AuditTextSchema } from './audit.ts';

/**
 * Tail host identity (docs/relay-protocol.md §18, docs/pairing.md "Pairing a host"): a Tail host on another machine
 * proves itself with a host key, and the daemon keeps only the public half. Gate owns who is paired; the kernel's `link`
 * session mode asks it, and Access redeems the pairing code that enrols one.
 *
 * A linked host is NOT a device. It holds exactly one grant, {@link HOST_GRANT}, and no route: a link session carries
 * process-bus frames only (§18), a `link` principal is refused by every route, and the bus stamps it `{ kind: 'host' }`.
 */

/** The one grant a paired host holds. No fleet, terminal, browser, filesystem, warden, pairing or secrets. */
export const HOST_GRANT = 'tails.link' as const;
export const HOST_GRANTS: readonly [typeof HOST_GRANT] = [HOST_GRANT];

/** The id a host key is registered under: the `linkId` of §18 (1 to 64 of `A-Z a-z 0-9 _ . -`; never `/`). */
export const HostIdSchema = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/u, 'not a host id');

/** What the owner called the host (or it called itself): one line, bounded, and never one of the log's fixed actors. */
export const HostNameSchema = AuditTextSchema.max(64);

/** The host's Ed25519 public key as SubjectPublicKeyInfo, unpadded base64url. The private half never reaches the daemon. */
export const HostKeySchema = z
  .string()
  .min(16)
  .max(256)
  .regex(/^[A-Za-z0-9_-]+$/u, 'not an unpadded base64url key');

export const LinkedHostSchema = z.strictObject({
  id: HostIdSchema,
  name: HostNameSchema,
  key: HostKeySchema,
  pairedAt: InstantSchema,
  lastLinkedAt: InstantSchema.optional(),
  /** Paired by the admin token over loopback at first boot, not by a code: the Tail host on this machine. */
  local: z.boolean(),
});
export type LinkedHost = z.infer<typeof LinkedHostSchema>;

/** At most this many hosts are paired at once. Past it a pairing is refused until one is revoked. */
export const HOSTS_MAX = 16;

/** How many revoked ids are remembered, the newest: a host is told it was revoked only while its id is one of them. */
export const HOSTS_REVOKED_KEPT = 256;

export const HostsFileSchema = z.strictObject({
  hosts: z.array(LinkedHostSchema).max(HOSTS_MAX),
  revoked: z.array(HostIdSchema).max(HOSTS_REVOKED_KEPT).optional(),
});
export type HostsFileValue = z.infer<typeof HostsFileSchema>;

/** `state/gate/hosts.json` (`0600`): the public keys of the hosts this daemon trusts. Names, ids and public keys only. */
export const HostsFile = defineState({
  name: 'hosts',
  path: 'hosts.json',
  store: 'json',
  format: 1,
  schema: HostsFileSchema,
  mode: 0o600,
});

/** A host as a person sees it (Settings › Machines › Linked hosts): never its key. */
export const LinkedHostViewSchema = LinkedHostSchema.omit({ key: true });
export type LinkedHostView = z.infer<typeof LinkedHostViewSchema>;

export const HostsViewSchema = z.strictObject({ hosts: z.array(LinkedHostViewSchema) });
export type HostsView = z.infer<typeof HostsViewSchema>;

/** The body a Tail host on THIS machine posts at first boot to be paired (decided by `arrivedOnHost`, never a header). */
export const LocalHostBodySchema = z.strictObject({ name: HostNameSchema, key: HostKeySchema });

export type EnrollRefusal = 'reserved-name' | 'key-in-use' | 'too-many' | 'not-saved';

export type Enrolled =
  | { readonly ok: true; readonly host: LinkedHostView }
  | { readonly ok: false; readonly refusal: EnrollRefusal };

/**
 * What Gate offers Access: enrol the host a redeemed `--host` code named. Access owns the code and its limits; Gate owns
 * what a paired host IS. The key arrives already proved by the session layer (the redeeming session signed with it).
 */
export interface HostEnroller {
  enroll(input: { readonly name: string; readonly key: string }): Promise<Enrolled>;
}

/** The bus's answer to a hello from a linked host: its welcome and who it is, or the refusal code. */
export type LinkedHello =
  | { readonly ok: true; readonly welcome: WelcomeFrame; readonly principal: HostPrincipal }
  | { readonly ok: false; readonly code: HelloRefusalCode };

/** What the composer of a link decides: the one build this daemon runs and what a linked host is welcomed with. */
export interface LinkAdmissionOptions {
  /** The hash of THIS daemon's build: a host on any other is refused (one build, docs/process-bus.md rule 1). */
  readonly build: () => BuildHash;
  /** The welcome for a linked host: its grants and the host methods `tails.link` allows, decided by the composition. */
  readonly welcome: (hostId: string) => WelcomeFrame;
}

/** The two decisions a host link needs from Gate, given as the kernel's link dispatch asks for them. */
export interface LinkAdmission {
  /** Whether this proven holder may open a link now. The one refusal an unknown or revoked host gets. */
  admit(open: LinkOpen): Promise<boolean>;
  /** Judges the bus hello of a link. Identity comes from the host key the link proved, never from the hello. */
  hello(open: LinkOpen, hello: HelloFrame): Promise<LinkedHello>;
  /** The name this link's forwarded request ids carry: the host and this link's own incarnation. */
  forwardName(open: LinkOpen): string | undefined;
}

/** Everything Gate offers about linked hosts: enrolment for Access, and link admission for whoever composes the link. */
export interface HostsApi extends HostEnroller {
  admission(options: LinkAdmissionOptions): LinkAdmission;
}

export const HostsPort = definePort<HostsApi>('gate-hosts');
