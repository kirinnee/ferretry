import { randomUUID } from 'node:crypto';
import {
  MCP_SCREEN_CHANGED,
  MCP_SCREEN_LIMITS,
  type McpScreen,
  type McpScreenDecision,
  type McpScreensApproveRequest,
  type McpScreensReview,
  type McpScreenUse,
} from '../../../contract/screens.ts';
import type { McpCatalogStateFile } from '../../../contract/catalog-state.ts';
import { McpInventoryRefusal } from '../../lib/inventory/service.ts';
import type { McpCatalog } from '../../lib/catalog/service.ts';
import { screenHash, type ScreenSource } from './exchange.ts';

export interface ScreenServer {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  /** The whole definition's digest, identical to the repository trust grant's digest. */
  readonly digest: string;
  readonly trusted?: boolean;
}
interface ScreenReader {
  resolve(id: string, ferretId?: string): Promise<ScreenServer>;
  read(
    id: string,
    ferretId?: string,
  ): Promise<{ readonly server: ScreenServer; readonly screens: readonly ScreenSource[] }>;
  forUse(use: McpScreenUse): Promise<ScreenServer | undefined>;
}
interface Snapshot {
  readonly review: McpScreensReview;
  readonly until: number;
  readonly ferretId?: string;
}
export interface ScreensDeps {
  readonly reader: ScreenReader;
  readonly state: { read(): Promise<McpCatalogStateFile>; update: McpCatalog['update'] };
  readonly refusal: (html: string) => Promise<string | undefined>;
  readonly now: () => number;
  readonly changed?: () => void;
}
const refuse = (sentence: string): never => {
  throw new McpInventoryRefusal(409, 'mcp_screens_review', sentence);
};
const pinsOf = (screens: readonly McpScreen[]) =>
  Object.fromEntries(screens.map(screen => [screen.uri, screen.sha256]));
const samePins = (left: Readonly<Record<string, string>>, right: Readonly<Record<string, string>>) =>
  Object.keys(left).length === Object.keys(right).length &&
  Object.entries(left).every(([uri, hash]) => right[uri] === hash);

/** Ephemeral reads are never approvals. The existing catalog write queue owns every durable decision. */
export class McpScreens {
  readonly #snapshots = new Map<string, Snapshot>();
  readonly #changed = new Set<string>();
  constructor(private readonly deps: ScreensDeps) {}

  async read(id: string, ferretId?: string): Promise<McpScreensReview> {
    const read = await this.deps.reader.read(id, ferretId);
    if (read.screens.length > MCP_SCREEN_LIMITS.count) refuse('A server can have at most 16 screens in one review.');
    let bytes = 0;
    const screens: McpScreen[] = [];
    for (const screen of read.screens) {
      const size = new TextEncoder().encode(screen.html).byteLength;
      bytes += size;
      if (bytes > MCP_SCREEN_LIMITS.bytes) refuse('Screens together must be at most 2 MiB to review.');
      if (screens.some(earlier => earlier.uri === screen.uri)) refuse('The server listed the same screen twice.');
      const refusal = screen.network
        ? 'This screen asks for network access. It cannot be approved.'
        : await this.deps.refusal(screen.html);
      screens.push({
        uri: screen.uri,
        name: screen.name,
        html: screen.html,
        tools: [...screen.tools],
        sha256: screenHash(screen.html),
        bytes: size,
        ...(refusal === undefined ? {} : { refusal }),
      });
    }
    const review: McpScreensReview = {
      id,
      server: read.server.name,
      source: read.server.source,
      digest: read.server.digest,
      snapshot: randomUUID(),
      screens,
    };
    for (const [key, value] of this.#snapshots) if (value.until <= this.deps.now()) this.#snapshots.delete(key);
    while (this.#snapshots.size >= MCP_SCREEN_LIMITS.snapshots)
      this.#snapshots.delete(this.#snapshots.keys().next().value as string);
    this.#snapshots.set(review.snapshot, {
      review,
      until: this.deps.now() + MCP_SCREEN_LIMITS.snapshotMs,
      ...(ferretId === undefined ? {} : { ferretId }),
    });
    return review;
  }

  async approve(request: McpScreensApproveRequest): Promise<{ readonly server: string; readonly count: number }> {
    const snapshot = this.#snapshots.get(request.snapshot);
    if (
      snapshot === undefined ||
      snapshot.until <= this.deps.now() ||
      snapshot.review.id !== request.id ||
      snapshot.ferretId !== request.ferretId
    )
      refuse('This review expired. Read the screens again before approving them.');
    const review = (snapshot as Snapshot).review;
    if (review.screens.length === 0) refuse('This server has no screens to allow.');
    if (review.screens.some(screen => screen.refusal !== undefined)) refuse('A refused screen cannot be approved.');
    if (!samePins(request.pins, pinsOf(review.screens)))
      refuse('These hashes are not the screens you reviewed. Read them again.');
    const server = await this.deps.reader.resolve(request.id, request.ferretId);
    if (server.trusted === false) refuse('Approve and turn on this server before approving its screens.');
    if (server.digest !== review.digest) refuse('This server changed while you reviewed its screens. Read them again.');
    await this.deps.state.update(file => ({
      file: {
        ...file,
        screens: {
          ...file.screens,
          [server.digest]: {
            on: true,
            pins: { ...request.pins },
            at: new Date(this.deps.now()).toISOString(),
          },
        },
      },
      result: undefined,
    }));
    this.#changed.delete(server.digest);
    this.#snapshots.delete(request.snapshot);
    return { server: server.name, count: review.screens.length };
  }

  async status(id?: string, ferretId?: string) {
    const file = await this.deps.state.read();
    const entries =
      id === undefined
        ? Object.entries(file.screenBindings[ferretId ?? ''] ?? {}).map(([name, digest]) => ({ name, digest }))
        : [await this.deps.reader.resolve(id, ferretId)];
    return {
      servers: entries.map(server => ({
        server: server.name,
        on: file.screens[server.digest]?.on === true && !this.#changed.has(server.digest),
        approved: Object.keys(file.screens[server.digest]?.pins ?? {}).length > 0,
        changed: file.screens[server.digest]?.changed === true || this.#changed.has(server.digest),
      })),
    };
  }

  async switch(id: string, on: boolean, ferretId?: string): Promise<{ readonly server: string; readonly on: boolean }> {
    const server = await this.deps.reader.resolve(id, ferretId);
    if (on && server.trusted === false) refuse('Approve and turn on this server before turning on its screens.');
    await this.deps.state.update(file => {
      const approval = file.screens[server.digest];
      if (on && (approval === undefined || Object.keys(approval.pins).length === 0))
        refuse('Review and approve this server’s screens before turning them on.');
      if (on && (approval?.changed === true || this.#changed.has(server.digest)))
        refuse('This screen changed since you approved it. Review and allow it again before turning screens on.');
      const identities = on
        ? [server.digest]
        : [
            server.digest,
            ...Object.values(file.screenBindings).flatMap(bindings =>
              bindings[server.name] === undefined ? [] : [bindings[server.name] as string],
            ),
          ];
      const screens = { ...file.screens };
      for (const digest of identities) {
        const held = screens[digest];
        if (held !== undefined) screens[digest] = { ...held, on };
      }
      return { file: { ...file, screens }, result: undefined };
    });
    return { server: server.name, on };
  }

  async allowed(use: McpScreenUse): Promise<McpScreenDecision> {
    try {
      const server = await this.deps.reader.forUse(use);
      if (server === undefined)
        return { allowed: false, reason: 'This server is not available. Review it in Settings › MCP.' };
      const approval = (await this.deps.state.read()).screens[server.digest];
      if (this.#changed.has(server.digest)) return { allowed: false, reason: MCP_SCREEN_CHANGED };
      if (approval?.on !== true)
        return {
          allowed: false,
          reason: approval?.changed === true ? MCP_SCREEN_CHANGED : 'Screens are off for this server.',
        };
      if (approval.pins[use.resourceUri] !== use.sha256 || screenHash(use.html) !== use.sha256) {
        try {
          await this.deps.state.update(file => {
            const held = file.screens[server.digest];
            if (held?.on !== true || !samePins(held.pins, approval.pins)) return { result: undefined };
            this.#changed.add(server.digest);
            return {
              file: { ...file, screens: { ...file.screens, [server.digest]: { ...held, on: false, changed: true } } },
              result: undefined,
            };
          });
          this.deps.changed?.();
        } catch {
          this.#changed.add(server.digest);
          // A failed off write never releases changed bytes or changes the fixed refusal below.
        }
        return { allowed: false, reason: MCP_SCREEN_CHANGED };
      }
      return { allowed: true };
    } catch {
      return { allowed: false, reason: 'Screen approval could not be checked. Review it in Settings › MCP.' };
    }
  }
}
