import { createHash } from 'node:crypto';
import { z } from 'zod';

/**
 * AN SSH KEY FOR ANY SERVER (W3-3b part 2; https://ferretry-secrets.pages.dev/sign-in/ "In a terminal", /scopes/ "Through the machine").
 * Pure schemas and projections: nothing here reads a store, a file or a process.
 *
 * - An account of kind `ssh-key` holds ONE private key, sealed (its seal is the record's commit point), the PUBLIC key and its
 *   fingerprint, and SERVERS: `user@host[:port]` and the host keys the OWNER pinned for it. The owner's view says that a key
 *   exists and shows the public half; no route answers the private key.
 * - A host key is pinned only by the owner confirming its fingerprint ({@link PinHostKeyRequestSchema}); a ferret never pins one.
 * - What a ferret asks (`POST /v1/ssh-plan`) answers the command to run, never a key.
 */

export const MAX_SSH_SERVERS = 16;
export const MAX_SSH_HOST_KEYS = 4;
/** The longest private key accepted: a 4096-bit RSA key is under 4 KiB; this bounds a paste. */
export const SSH_PRIVATE_KEY_MAX_LENGTH = 16_384;

export const SshServerIdSchema = z.string().regex(/^ss_[0-9a-f]{8}$/u, 'an SSH server id is ss_ and 8 hex digits');
export type SshServerId = z.infer<typeof SshServerIdSchema>;

const SshUserSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/u, 'a user name is letters, digits, _ . - (32 at most)');
/** A DNS name or an IPv4 address: never an option-looking word, never a bracketed form. */
const SshHostSchema = z
  .string()
  .max(253)
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/u, 'a server is a host name or an IPv4 address');
const SshPortSchema = z.number().int().min(1).max(65_535);

/** A host key as ssh publishes it: its type, the base64 blob and the fingerprint the owner compares. */
export const HostKeySchema = z.strictObject({
  type: z.string().regex(/^(?:ssh-[a-z0-9]+|ecdsa-sha2-nistp(?:256|384|521)|sk-[a-z0-9@.-]+)$/u),
  key: z
    .string()
    .regex(/^[A-Za-z0-9+/]+={0,2}$/u)
    .max(2_048),
  fingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/u),
});
export type HostKey = z.infer<typeof HostKeySchema>;

/** A server as it rests: where it is and the host keys the owner pinned (none until the owner confirms one). */
export const SshServerRecordSchema = z.strictObject({
  id: SshServerIdSchema,
  user: SshUserSchema,
  host: SshHostSchema,
  port: SshPortSchema.optional(),
  hostKeys: z.array(HostKeySchema).max(MAX_SSH_HOST_KEYS).optional(),
  pinnedAt: z.string().min(1).optional(),
});
export type SshServerRecord = z.infer<typeof SshServerRecordSchema>;

/** What an SSH key account holds: the seal (its commit point), the public half, and the servers. */
export const SshKeyRecordSchema = z.strictObject({
  seal: z.string().regex(/^L[0-9A-F]{24}_SSH_[0-9A-F]{8}$/u),
  publicKey: z.string().min(1).max(1_024),
  fingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/u),
  servers: z.array(SshServerRecordSchema).max(MAX_SSH_SERVERS),
});
export type SshKeyRecord = z.infer<typeof SshKeyRecordSchema>;

// ── The owner's view: the public half, never the private one ─────────────────────────────────────

export const SshServerSummarySchema = z.strictObject({
  id: SshServerIdSchema,
  user: SshUserSchema,
  host: SshHostSchema,
  port: SshPortSchema.optional(),
  /** `user@host` or `user@host:port`, as the owner typed it. */
  target: z.string().min(3),
  /** The pinned host keys' fingerprints; empty until the owner confirms one. */
  pinned: z
    .array(z.strictObject({ type: HostKeySchema.shape.type, fingerprint: HostKeySchema.shape.fingerprint }))
    .readonly(),
});
export type SshServerSummary = z.infer<typeof SshServerSummarySchema>;

export const SshKeySummarySchema = z.strictObject({
  publicKey: z.string().min(1),
  fingerprint: HostKeySchema.shape.fingerprint,
  servers: z.array(SshServerSummarySchema).readonly(),
});
export type SshKeySummary = z.infer<typeof SshKeySummarySchema>;

/** `user@host` or `user@host:port`. */
export const targetOf = (server: Pick<SshServerRecord, 'user' | 'host' | 'port'>): string =>
  `${server.user}@${server.host}${server.port === undefined ? '' : `:${String(server.port)}`}`;

/** The owner's view of the SSH key part of an account. The one projection: the seal's name stays behind. */
export function sshKeySummaryOf(ssh: SshKeyRecord | undefined): SshKeySummary | undefined {
  if (ssh === undefined) return undefined;
  return {
    publicKey: ssh.publicKey,
    fingerprint: ssh.fingerprint,
    servers: ssh.servers.map(server => ({
      id: server.id,
      user: server.user,
      host: server.host,
      ...(server.port === undefined ? {} : { port: server.port }),
      target: targetOf(server),
      pinned: (server.hostKeys ?? []).map(({ type, fingerprint }) => ({ type, fingerprint })),
    })),
  };
}

// ── The owner's writes ───────────────────────────────────────────────────────────────────────────

/**
 * `POST /v1/accounts/:id/ssh-key`: the key arrives pasted (`privateKey`, an unencrypted OpenSSH or PEM private key, sealed on
 * arrival and never answered) or is made here (`make`, an ed25519 key made in the daemon). Replacing a key forgets the pins
 * of no server: they are the SERVER's host keys, not the key's.
 */
export const PutSshKeyRequestSchema = z.union([
  z.strictObject({ privateKey: z.string().min(40).max(SSH_PRIVATE_KEY_MAX_LENGTH) }),
  z.strictObject({ make: z.literal(true) }),
]);
export type PutSshKeyRequest = z.infer<typeof PutSshKeyRequestSchema>;

/** The target as typed: `user@host` or `user@host:port`. */
export const SshTargetSchema = z.string().trim().min(3).max(320);

/** `POST /v1/accounts/:id/ssh-servers`. */
export const AddSshServerRequestSchema = z.strictObject({ target: SshTargetSchema });

/** `GET …/ssh-servers/:server/host-key` answers the host keys the server shows NOW, for the owner to compare. Nothing is pinned. */
export const SshHostKeysSeenSchema = z.strictObject({
  server: SshServerIdSchema,
  seen: z
    .array(HostKeySchema)
    .max(MAX_SSH_HOST_KEYS * 2)
    .readonly(),
});
export type SshHostKeysSeen = z.infer<typeof SshHostKeysSeenSchema>;

/** `PUT …/ssh-servers/:server/pin`: the owner pins the host key whose fingerprint they confirmed. */
export const PinHostKeyRequestSchema = z.strictObject({ fingerprint: HostKeySchema.shape.fingerprint });

// ── Parsing and pure facts ───────────────────────────────────────────────────────────────────────

export interface SshTarget {
  readonly user: string;
  readonly host: string;
  readonly port?: number;
}

/** `user@host[:port]`, or `undefined` when it is not exactly that. The port is a number or absent (22 is written down as absent). */
export function parseSshTarget(text: string): SshTarget | undefined {
  const at = text.indexOf('@');
  if (at < 1 || text.indexOf('@', at + 1) !== -1) return undefined;
  const user = SshUserSchema.safeParse(text.slice(0, at));
  const rest = text.slice(at + 1);
  const colon = rest.lastIndexOf(':');
  const hostText = colon === -1 ? rest : rest.slice(0, colon);
  const portText = colon === -1 ? undefined : rest.slice(colon + 1);
  const host = SshHostSchema.safeParse(hostText.toLowerCase());
  if (!user.success || !host.success) return undefined;
  if (portText === undefined) return { user: user.data, host: host.data };
  if (!/^[0-9]{1,5}$/u.test(portText)) return undefined;
  const port = SshPortSchema.safeParse(Number(portText));
  if (!port.success) return undefined;
  return { user: user.data, host: host.data, ...(port.data === 22 ? {} : { port: port.data }) };
}

/** `SHA256:` + the unpadded base64 of the SHA-256 of a key blob, as `ssh-keygen -l` prints it. */
export const fingerprintOfBlob = (blob: Uint8Array): string =>
  `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/u, '')}`;

/** The fingerprint of a one-line OpenSSH public key (`ssh-ed25519 AAAA… comment`), or `undefined` when it is not one. */
export function fingerprintOfPublicKey(line: string): string | undefined {
  const [, blob] = line.trim().split(/\s+/u);
  if (blob === undefined || !/^[A-Za-z0-9+/]+={0,2}$/u.test(blob)) return undefined;
  return fingerprintOfBlob(Buffer.from(blob, 'base64'));
}

/** One `ssh-keyscan` output line (`host type key`) as a host key, or `undefined` for a comment or anything odd. */
export function hostKeyOfScanLine(line: string): HostKey | undefined {
  if (line.startsWith('#')) return undefined;
  const [, type, key] = line.trim().split(/\s+/u);
  if (type === undefined || key === undefined) return undefined;
  const parsed = HostKeySchema.safeParse({ type, key, fingerprint: fingerprintOfBlob(Buffer.from(key, 'base64')) });
  return parsed.success ? parsed.data : undefined;
}

/** How `known_hosts` names a server: the bare host on port 22, `[host]:port` otherwise. */
export const knownHostsName = (server: Pick<SshServerRecord, 'host' | 'port'>): string =>
  server.port === undefined ? server.host : `[${server.host}]:${String(server.port)}`;

/** The `known_hosts` text that pins exactly the host keys the owner confirmed for `server`; empty while none is. */
export const knownHostsOf = (server: SshServerRecord): string =>
  (server.hostKeys ?? []).map(each => `${knownHostsName(server)} ${each.type} ${each.key}\n`).join('');

// ── A ferret's `ssh` (the shim asks the daemon what to run) ──────────────────────────────────────

/** `POST /v1/ssh-plan`: what the ferret typed after `ssh`, as words. */
export const SshPlanRequestSchema = z.strictObject({
  argv: z.array(z.string().max(8_192)).max(512),
});
export type SshPlanRequest = z.infer<typeof SshPlanRequestSchema>;

/**
 * What the shim does next: `pass` runs the real ssh with the words as typed (no Ferretry identity); `run` runs `program` with `argv`
 * (the account's agent and the pinned `known_hosts` named in it); `refused` says why in a sentence and runs nothing. No key is in it:
 * an agent socket and a public key file are paths.
 */
export const SshPlanAnswerSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pass'), program: z.string().startsWith('/') }),
  z.strictObject({ kind: z.literal('run'), program: z.string().startsWith('/'), argv: z.array(z.string()).readonly() }),
  z.strictObject({ kind: z.literal('refused'), message: z.string().min(1).max(1_000) }),
]);
export type SshPlanAnswer = z.infer<typeof SshPlanAnswerSchema>;

// ── The owner's yes for a server (Ask first) ─────────────────────────────────────────────────────

export const SshGrantCardSchema = z.strictObject({
  ask: z.string().min(1),
  revision: z.number().int().min(0),
  raisedAt: z.string().min(1),
  ferret: z.string().min(1),
  /** `user@host[:port]`: where the ferret wants to go. Never the account or the key. */
  target: z.string().min(3),
});
export type SshGrantCardView = z.infer<typeof SshGrantCardSchema>;

export const SshGrantListSchema = z.strictObject({ cards: z.array(SshGrantCardSchema).readonly() });
export type SshGrantList = z.infer<typeof SshGrantListSchema>;

/** `POST /v1/ssh-grants/:ask/answer`: the owner's yes or no to the card they saw (its ask and revision). */
export const AnswerSshGrantRequestSchema = z.strictObject({
  ask: z.string().min(1),
  revision: z.number().int().min(0),
  yes: z.boolean(),
});
export const SshGrantAnswerSchema = z.strictObject({
  kind: z.enum(['granted', 'declined', 'changed', 'no-card']),
});
export type SshGrantAnswerView = z.infer<typeof SshGrantAnswerSchema>;
