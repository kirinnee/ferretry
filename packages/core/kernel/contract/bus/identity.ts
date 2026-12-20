import type { Brand } from '@ferretry/std';
import type { PluginId } from '../ids.ts';

/**
 * The Process bus (CORE-30a): the one wire between the daemon (the HOST) and a process it hosts (a Tail host, a Work
 * host, a code plugin, later a background job or a terminal). TYPES ONLY here; CORE-30 builds the engine.
 *
 * ONE VERSION. There is no negotiation and no older reader: both ends speak protocol {@link BUS_PROTOCOL} from the
 * same build, or the hello is refused with a sentence (`./hello.ts`). A change to any frame bumps the number.
 */
export const BUS_PROTOCOL = 1 as const;
export type BusProtocol = typeof BUS_PROTOCOL;

/**
 * What a hosted process IS, as the host registered it (`tails`, `work`, `plugin-host`, …). OPEN on purpose: the kernel
 * names no kind, no plugin and no runner (audit #3), so a new kind is a registration, never a core edit.
 */
export type ProcessKind = Brand<string, 'ProcessKind'>;

/**
 * Which one of its kind and owner: the host picks it (one per plugin, one per terminal, `main` for a singleton).
 *
 * BLUE/GREEN: two processes of one kind and owner may be live at once with DIFFERENT build hashes (a code plugin
 * updated while the old build still drains) by taking two instances, say `blue` and `green`. Each instance has its
 * own epoch counter, its own build hash in the hello check and its own caps. A ledgered request replayed after the
 * switch answers from the shared `requests` row (CORE-6d, keyed by caller and request id, not by process), so it
 * never runs twice whichever instance now serves it; a `none` method's answer memory is per process and may restart.
 */
export type ProcessInstance = Brand<string, 'ProcessInstance'>;

/**
 * One START of one process. The host hands a fresh, larger number to every start of the same kind, owner and instance
 * and never reuses one, so anything stamped with an old epoch (a request in flight, a stream position) is known stale.
 * It is NOT a stream's data epoch: a stream's versions carry their own (`./streams.ts`).
 */
export type ProcessEpoch = Brand<number, 'ProcessEpoch'>;

/**
 * The hash of the program bytes a process runs (lowercase hex SHA-256). For the kernel's own processes it is this
 * build of `fyd`; for a code plugin it is the bundle an approval was given for, so an approval binds to ONE hash.
 */
export type BuildHash = Brand<string, 'BuildHash'>;

/** Who a hosted process is. The host decides all of it at launch; the process only repeats it in its hello. */
export interface ProcessIdentity {
  readonly kind: ProcessKind;
  /** The plugin (or core piece) the process works for: its grants come from that owner's manifest, never more. */
  readonly owner: PluginId;
  readonly instance: ProcessInstance;
  readonly epoch: ProcessEpoch;
}

/**
 * Who a host → process request is ON BEHALF OF, stamped by the host on every such request (`HostRequestFrame`). The
 * process cannot set it: its own requests carry none, and the type refuses one. IDS ONLY — no key, no token, no
 * secret — so it is safe on the wire (it holds nothing `Unsendable`). A plugin that wants to act differently for an
 * owner, a device, an agent or a linked host reads it from the request's context.
 */
export type HostPrincipal =
  | { readonly kind: 'owner' }
  /** The paired device. */
  | { readonly kind: 'device'; readonly deviceId: string }
  /** The ferret. */
  | { readonly kind: 'agent'; readonly ferretId: string }
  /**
   * A linked host: a Tail host that reached the daemon over a host link, not one it launched. Its id comes from the
   * host key the gate admitted the link on, never from anything the process said. An id only, and it holds exactly
   * `tails.link` (the gate's host registry): a union, so a `host` that names no host cannot be written.
   */
  | { readonly kind: 'host'; readonly hostId: string };
