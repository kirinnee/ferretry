/**
 * What a harness plugin hands Runtimes to read the person's own setup for the first-run import: the host scan's inputs and
 * results, and what a harvest exchanges. Split from `./harness-kit.ts` (the kit itself) only to keep that file small; both are
 * exported from `./index.ts`.
 */

import type { LeftBehind } from './left-behind.ts';
import type { KitSettingsFormat, KitSettingsObject } from './harness-kit.ts';

/** One login a host scan found. Display only. */
export interface KitHostLogin {
  readonly state: 'signed-in' | 'refresh-due' | 'not-signed-in' | 'unreadable' | 'not-shareable' | 'unknown';
  readonly email?: string;
  readonly reason?: string;
}

/** One guarded host document read; `source` is its absolute path. */
export type KitHostDocumentRead =
  | { readonly kind: 'text'; readonly source: string; readonly text: string; readonly bytes: number }
  | { readonly kind: 'absent'; readonly source: string }
  | { readonly kind: 'too-large'; readonly source: string; readonly bytes: number }
  | { readonly kind: 'unreadable'; readonly source: string; readonly reason: string };

/** A host skill folder and the digest of its whole content. */
export interface KitHostSkill {
  readonly item: string;
  readonly source: string;
  readonly digest: string;
}

/** A project instructions file, only checked for existence; its content is never read. */
export interface KitProjectInstructionHint {
  readonly path: string;
  readonly file: string;
  readonly verified: boolean;
}

/** Setup documents and safe login facts, before Runtimes locates commands and reports missing MCP commands. */
export interface KitHostSetup {
  readonly login: KitHostLogin;
  readonly instructions: KitHostDocumentRead;
  readonly settings: KitHostDocumentRead;
  readonly mcp?: KitHostDocumentRead;
  /** A separate hooks document, for a harness that keeps its hooks outside its settings. Only counted, never imported. */
  readonly hooks?: KitHostDocumentRead;
  readonly projectInstructions?: readonly KitProjectInstructionHint[];
  readonly skills: readonly KitHostSkill[];
  /** What this harness keeps in its home that an import does not take: named and counted, never read. */
  readonly leftBehind?: readonly LeftBehind[];
  readonly problems: readonly string[];
}

/** Host scan operations remain guarded by Runtimes' kernel roots; the harness chooses its own setup paths. */
export interface KitHostScanInput {
  readonly userHome: string;
  readonly configuredHome?: string;
  read(home: string, path: string): Promise<KitHostDocumentRead>;
  readUserMcp(): Promise<KitHostDocumentRead>;
  skills(
    home: string,
    directory: string,
  ): Promise<{ readonly found: readonly KitHostSkill[]; readonly problems: readonly string[] }>;
  /** How many `.md` files a folder of the home holds, at any depth; `undefined` when that could not be established (a link, no access, too much to look through). */
  countMarkdown(home: string, directory: string): Promise<number | undefined>;
  login(): Promise<KitHostLogin>;
  projectInstructions(mcp: KitHostDocumentRead): Promise<readonly KitProjectInstructionHint[]>;
}

/** A harness's own import document names and settings format. */
export interface KitImportSetup {
  readonly settingsFormat: KitSettingsFormat;
  readonly settingsFile: string;
  readonly instructionsName: string;
}

/** An imported environment: component references, safe plain values, and secret names only. */
export interface KitImportedEnvironment {
  readonly env: Record<string, string>;
  readonly secretKeys: string[];
  readonly dropped: string[];
  readonly gated: string[];
  readonly plain: { readonly name: string; readonly value: string }[];
  readonly minted: { readonly name: string; readonly secretName: string }[];
}

/** One provider the harness may run on, by the clues its preset declares (Logins' presets): names only. */
export interface KitProviderRow {
  readonly id: string;
  readonly label: string;
  readonly detect: {
    readonly hosts: readonly string[];
    readonly variables: readonly string[];
    readonly keyPrefixes: readonly string[];
  };
}

/** Where the person's own harness really runs, when its settings send it somewhere else than a sign-in. Names, never a value. */
export interface KitFoundProvider {
  /** The provider preset; absent for a gateway of the person's own. */
  readonly preset?: string;
  /** "Amazon Bedrock", or the gateway's host. */
  readonly name: string;
  /** What tells it apart: "profile acme". */
  readonly detail?: string;
  /** It has an address and no key among what an import takes: the key comes from a command, or there is none. */
  readonly lacksKey?: 'command' | 'none';
}

/** Shared import services with the harness's mutable settings copy; secret handling remains in Runtimes. */
export interface KitHarvestInput {
  readonly rest: Record<string, unknown>;
  readonly source: string;
  readonly mcpSource?: string;
  readonly parsedEnv?: unknown;
  /** A separate hooks document the host keeps, already parsed; present only when the host read one and it parsed. */
  readonly hooks?: { readonly source: string; readonly document: KitSettingsObject };
  /** The providers this machine knows, for `runsOn`. */
  readonly providers: readonly KitProviderRow[];
  readonly skippedEnv: boolean;
  readonly skippedModelSet: boolean;
  /** The mode every ferret of this harness runs in now: a host setting is said only when it is tighter than this one. */
  readonly permissionMode: 'auto' | 'skip';
  countHooks(block: KitSettingsObject): number;
  importEnvironment(value: unknown, prefix: string, source: string): KitImportedEnvironment;
}

/** The harness-owned parts of a harvest, before shared component and secret reconciliation. */
export interface KitHarvestParts {
  readonly hooks?: { readonly source: string; readonly count: number };
  /** What this harness's settings hold that an import does not take, or that does not count here. */
  readonly leftBehind?: readonly LeftBehind[];
  readonly envImport?: KitImportedEnvironment;
  readonly modelEnvironment?: KitSettingsObject;
  readonly mcpSource: string;
  /** Where the harness's own settings send it; absent when they send it nowhere. */
  readonly runsOn?: KitFoundProvider;
  /** Named profiles the host's settings declare (names and the two keys an import would keep): shown, never imported. */
  readonly profileHints?: readonly { readonly name: string; readonly model?: string; readonly effort?: string }[];
}
