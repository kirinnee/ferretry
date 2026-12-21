/**
 * The owning plugin supplies each item kind (design §4.9; lead-approved additive seam).
 * Methods and file guards are today's registry installer/publisher ports, split by kind.
 * A provider is called only after Registries' signature, preview, person and passkey checks.
 * Absence refuses that kind; it never grants access or supplies an empty inventory as truth.
 */
import { defineHook } from '@ferretry/kernel/contract';
import type { CallerGovernance } from '@ferretry/core-gate/contract';
import { z } from 'zod';
import { RegistryItemKindSchema } from '../wire.ts';
import type { RegistryProvenance, RegistrySkillFile, RegistryMcpUse } from '../wire/index.ts';
import type { SkillTreePort, McpSourceServer } from './sources.ts';
import type { ProjectSkillFiles, RuntimeSkillAssets } from './skill-files.ts';
import type { McpProjectFiles } from './mcp-files.ts';
export * from './sources.ts';
export * from './skill-files.ts';
export * from './mcp-files.ts';
export * from './package.ts';
export * from './parts.ts';

/**
 * Today's apply witness, tightened to a CLAIM: a provider must enforce it, never infer it from an actor label.
 * `claim` TAKES the caller's fresh passkey proof in one step (Gate's `claimFreshStepUp`): of two requests admitted on one
 * proof exactly one is answered `true`. It is asked BEFORE the act it allows, never read from the admission snapshot
 * and spent after, and there is no restore — an act that then fails has used the proof up. A caller with no proved
 * device is answered `false`.
 */
export interface FreshStepUpContext {
  readonly claim: () => boolean;
  readonly agent: boolean;
}
export interface RegistryRuntimeTarget {
  readonly id: string;
  readonly name: string;
  readonly profile: string;
  /** The harness the runtime runs, as its registry names it (`claude`, `codex`, or a harness's own key). */
  readonly harness: string;
}
export interface RegistryProfileTarget {
  readonly name: string;
}
export type RegistryInstallComponent =
  | {
      readonly kind: 'mcp';
      readonly command?: string;
      readonly args?: readonly string[];
      readonly env?: Readonly<Record<string, string>>;
      readonly url?: string;
      readonly auth?: 'oauth';
    }
  | { readonly kind: 'skills'; readonly items: readonly string[] };
interface RegistryInstallChangeBase {
  readonly kind: 'registry.install';
  readonly name: string;
  readonly component: RegistryInstallComponent;
  readonly files: readonly RegistrySkillFile[];
  readonly installedFrom: RegistryProvenance;
  readonly replace: boolean;
  readonly reviewedMcpUse?: RegistryMcpUse;
}
export type RegistryInstallChange = RegistryInstallChangeBase &
  (
    | { readonly profile: string; readonly storeOnly?: never }
    | {
        readonly component: Extract<RegistryInstallComponent, { kind: 'mcp' }>;
        readonly storeOnly: true;
        readonly profile?: never;
      }
  );
/** Per-kind runtime writes use the same proposal/revision and apply paths the owner plugin already owns. */
export interface RegistryRuntimeInstaller {
  /** Current profile/everywhere use, required for replacing a public/download MCP definition. Absence refuses. */
  mcpUse?(name: string): Promise<RegistryMcpUse>;
  runtimes(): Promise<{ readonly runtimes: readonly RegistryRuntimeTarget[] }>;
  profiles(): Promise<{ readonly profiles: readonly RegistryProfileTarget[] }>;
  /** The whole stored record, for internal edit hashing only; never a route answer. */
  storedComponent(name: string): Promise<unknown>;
  propose(change: {
    readonly kind: 'component.remove';
    readonly name: string;
    readonly removeFromProfiles: true;
  }): Promise<{ readonly id: string }>;
  apply(id: string, governance: CallerGovernance | undefined, fresh: FreshStepUpContext): Promise<unknown>;
  installRegistryItem(
    change: RegistryInstallChange,
    governance: CallerGovernance | undefined,
  ): Promise<{ readonly component: unknown }>;
}
export interface RegistrySkillProvider {
  readonly kind: 'skill';
  sources(): Promise<readonly { readonly path: string; readonly name: string }[]>;
  readonly tree: SkillTreePort;
  projectRoots(): Promise<readonly string[]>;
  readonly project: ProjectSkillFiles;
  readonly assets: RuntimeSkillAssets;
  readonly runtime: RegistryRuntimeInstaller;
}
export interface RegistryMcpProvider {
  readonly kind: 'mcp';
  sources(): Promise<readonly McpSourceServer[]>;
  projectRoots(): Promise<readonly string[]>;
  readonly project: McpProjectFiles;
  readonly runtime: RegistryRuntimeInstaller;
}
export type RegistryItemProvider = RegistrySkillProvider | RegistryMcpProvider;
/** Registries consumes providers; each owning plugin takes its key in this hook. */
export const RegistryItems = defineHook('registry.items', {
  mode: 'provide',
  // Package installs use RegistryParts; this provider protocol still owns the original item forms.
  key: RegistryItemKindSchema.exclude(['tool', 'plugin']),
  value: z.custom<RegistryItemProvider>(),
});

/**
 * A provider's refusal of one install, removal or read, carrying today's code and sentence. Registries answers it as
 * the fleet change it always was: `fleet_change_unknown` is 404, any other code is 409. A provider throws this
 * instead of an `ApiError` so the answer keeps today's code whichever plugin owns the kind.
 */
export class RegistryItemRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RegistryItemRefusal';
  }
}
