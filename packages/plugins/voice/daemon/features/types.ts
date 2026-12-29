import type { DaemonContext, FeatureContribution } from '@ferretry/kernel/manifest';
import type { VoiceApi } from '../../contract/index.ts';
import type manifest from '../../manifest.ts';
import type { FileProofs } from '../adapters/file-proofs.ts';
import type { OutboundProviderAuthorizer } from '../adapters/outbound-provider-authorizer.ts';
import type { VoiceHost } from '../adapters/voice-host-client.ts';
import type { SpeakerEmbedder } from '../../contract/speaker.ts';
import type { SpeechEngine } from '../lib/engine/engine.ts';
import type { Stay } from '../lib/engine/stay.ts';
import type { RoomKeeper } from '../lib/room/room-keeper.ts';
import type { SpeakerEmbedding } from '../lib/speaker/embedder.ts';
import type { NativeParts } from '../lib/native/catalog.ts';
import type { routeReplyVoice } from '../lib/reply/router.ts';
import type { VoiceStreamDeps } from '../lib/stream/accept.ts';
import type { StreamRegistry } from '../lib/stream/registry.ts';

/**
 * A Voice FEATURE: one file under `daemon/features/` (`NN-<feature>.feature.ts`), one default export, nothing else to
 * edit. The generator (`scripts/gen/registries.ts`) lists every such file into `daemon/generated/features.ts`, and
 * `build()` in `daemon/index.ts` composes the lot through the kernel kit's `composeFeatures` (routes, sockets and
 * members of the `voice` port, with its fault on a key two features serve), so a feature that adds a route, a socket
 * or a piece of the Voice port adds ONE file and touches no composition root.
 *
 * Features register in file-name order, and the numeric prefix is that order: the stop callbacks a feature adds keep
 * the order the one `build` function used to add them in.
 */
export interface VoiceFeature {
  /** What this feature is called in a wiring fault (a key two features serve, a feature that throws). Unique. */
  readonly id: string;
  /** Builds the feature from the shared context and returns what it serves. */
  readonly register: (f: VoiceContext) => FeatureContribution<VoiceApi> | undefined;
}

/**
 * Services one feature builds and another reads, at registration: a reader's file name sorts after the owner's, and
 * `built()` refuses loudly when nobody assigned the value yet.
 */
interface LateBindings {
  /** The voice host and what it shares with every engine (the `host` feature). */
  host?: VoiceHost;
  proofs?: FileProofs;
  /** How long an engine stays in memory once nobody uses it (the `host` feature). */
  stay?: Stay;
  /** The native engines' thread budget, platform and target (the `host` feature). */
  native?: NativeParts;
  /** What voice may take of the memory it shares with the ferrets (the `host` feature). */
  room?: RoomKeeper;
  /** The speech engine (the `engine` feature). */
  engine?: SpeechEngine;
  /** The machine's speaker embedder, which a voice stream may use to lock onto the caller's voice (the `speaker` feature). */
  speaker?: SpeakerEmbedding & SpeakerEmbedder;
  /** The voice a stream speaks in, chosen per use by `voice.yaml` (the `reply-voice` feature). */
  replyVoice?: ReturnType<typeof routeReplyVoice>;
  /** What the stream, its kept words and the entry route share: the live registry and how a turn reaches a ferret (the `stream` feature). */
  stream?: StreamShared;
}

/** What the stream's three features share. */
interface StreamShared {
  readonly registry: StreamRegistry;
  readonly send: VoiceStreamDeps['send'];
  readonly resolveFerret: VoiceStreamDeps['resolveFerret'];
  readonly fleetUseGranted: () => boolean;
  readonly log: VoiceStreamDeps['log'];
}

/** The shared context every feature registers against: what the kernel handed `build`, built once, in one place. */
export interface VoiceContext {
  /** The context the kernel handed Voice's `build`. */
  readonly daemon: DaemonContext<typeof manifest>;
  readonly kernel: DaemonContext<typeof manifest>['kernel'];
  readonly vault: DaemonContext<typeof manifest>['needs']['vault'];
  readonly gate: DaemonContext<typeof manifest>['needs']['gate'];
  readonly ferrets: DaemonContext<typeof manifest>['needs']['ferrets'];
  /** The Vault's outbound holder: a provider key is spent only through it, named by secret and allowed hosts. */
  readonly authorizer: OutboundProviderAuthorizer;
  /** A monotonic reading of the kernel's clock, for the services that time a call. */
  readonly stopwatch: { readonly monotonicMs: () => number };
  readonly late: LateBindings;
}

/** A value another feature assigns to `late`, read when registering: refused loudly when nobody assigned it. */
export function built<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`voice: the ${name} was read before any feature built it`);
  return value;
}
