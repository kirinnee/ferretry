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
}
export interface ScreenReader {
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
    if (review.screens.some(screen => screen.refusal !== undefined)) refuse('A refused screen cannot be approved.');
    if (!samePins(request.pins, pinsOf(review.screens)))
      refuse('These hashes are not the screens you reviewed. Read them again.');
    const server = await this.deps.reader.resolve(request.id, request.ferretId);
    if (server.digest !== review.digest) refuse('This server changed while you reviewed its screens. Read them again.');
    await this.deps.state.update(file => ({
      file: {
        ...file,
        screens: {
          ...file.screens,
          [server.digest]: {
            on: false,
            pins: { ...request.pins },
            at: new Date(this.deps.now()).toISOString(),
          },
        },
      },
      result: undefined,
    }));
    this.#snapshots.delete(request.snapshot);
    return { server: server.name, count: review.screens.length };
  }

  async allowed(use: McpScreenUse): Promise<McpScreenDecision> {
    try {
      const server = await this.deps.reader.forUse(use);
      if (server === undefined)
        return { allowed: false, reason: 'This server is not available. Review it in Settings › MCP.' };
      const approval = (await this.deps.state.read()).screens[server.digest];
      if (approval?.on !== true) return { allowed: false, reason: 'Screens are off for this server.' };
      if (approval.pins[use.resourceUri] !== use.sha256 || screenHash(use.html) !== use.sha256)
        return { allowed: false, reason: MCP_SCREEN_CHANGED };
      if ((await this.deps.refusal(use.html)) !== undefined) return { allowed: false, reason: MCP_SCREEN_CHANGED };
      return { allowed: true };
    } catch {
      return { allowed: false, reason: 'Screen approval could not be checked. Review it in Settings › MCP.' };
    }
  }
}
