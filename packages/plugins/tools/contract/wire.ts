/** The wire shapes of `/v1/tools…` (REG-W4a). Strict where we write them; the CLI parses every answer with them. */
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { SignInStateSchema, SecretReferenceSchema } from './install.ts';
import {
  ExpiryRuleSchema,
  FlakeSchema,
  InstallNameSchema,
  PackageSecretSchema,
  SecretNameSchema,
  SetupSchema,
  SkillFileSchema,
  ToolNameSchema,
  ToolPackageSchema,
} from './package.ts';

export const ProjectRefSchema = z.strictObject({ id: z.string().min(1), name: z.string().min(1) });

/** `fy tool add`: a package folder's contents (new or changed package) or the name of a package already added. */
export const ToolAddRequestSchema = z
  .strictObject({
    /** A project's id, name or folder. */
    project: z.string().trim().min(1).max(500),
    as: InstallNameSchema,
    tool: ToolNameSchema.optional(),
    package: z.strictObject({ manifest: ToolPackageSchema, skill: z.array(SkillFileSchema).max(200) }).optional(),
    /** Slot → the NAME of the secret that holds its value. A value is never sent: a name is `UPPER_SNAKE`. */
    secrets: z.record(SecretNameSchema, z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/u)).optional(),
    skipSignIn: z.boolean().optional(),
  })
  .refine(request => (request.tool === undefined) !== (request.package === undefined), {
    message: 'name either a tool already added or a package folder, not both and not neither',
  });
export type ToolAddRequest = z.infer<typeof ToolAddRequestSchema>;

export const ToolUseRequestSchema = z.strictObject({
  tool: ToolNameSchema,
  install: InstallNameSchema,
  project: z.string().trim().min(1).max(500).optional(),
});
export type ToolUseRequest = z.infer<typeof ToolUseRequestSchema>;

export const ToolInstallRowSchema = z.strictObject({
  project: z.strictObject({ id: z.string().min(1), name: z.string().min(1) }),
  tool: ToolNameSchema,
  install: InstallNameSchema,
  /** `aws · work` */
  label: z.string().min(1),
  default: z.boolean(),
  signIn: SignInStateSchema,
  addedAt: InstantSchema,
  signedInAt: InstantSchema.optional(),
  setup: SetupSchema.shape.kind,
  expiry: ExpiryRuleSchema,
  selfMaintaining: z.boolean(),
  /** Renewal facts belong to this project's selected package, which can differ from the global summary. */
  timeLeft: z.strictObject({ command: z.array(z.string()) }).optional(),
  packageRevision: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
  /** Slot, pointer and whether the package needs it. Pointers only. */
  secrets: z.array(z.strictObject({ slot: SecretNameSchema, reference: SecretReferenceSchema, required: z.boolean() })),
});
export type ToolInstallRow = z.infer<typeof ToolInstallRowSchema>;

export const ToolPackageSummarySchema = z.strictObject({
  name: ToolNameSchema,
  title: z.string().optional(),
  describe: z.string().optional(),
  flake: FlakeSchema,
  setup: SetupSchema,
  secrets: z.array(PackageSecretSchema),
  expiry: ExpiryRuleSchema,
  timeLeft: z.strictObject({ command: z.array(z.string()) }).optional(),
  selfMaintaining: z.boolean(),
  skillFiles: z.number().int().nonnegative(),
  installs: z.number().int().nonnegative(),
  /** Only a held edit names it: stored so a confirmed install finds its tool, but nothing can be added from it until the owner confirms. */
  pending: z.boolean(),
});
export type ToolPackageSummary = z.infer<typeof ToolPackageSummarySchema>;

export const ToolListAnswerSchema = z.strictObject({
  packages: z.array(ToolPackageSummarySchema),
  installs: z.array(ToolInstallRowSchema),
});
export type ToolListAnswer = z.infer<typeof ToolListAnswerSchema>;

export const ToolPackageFilesSchema = z.strictObject({
  manifest: ToolPackageSchema,
  skill: z.array(SkillFileSchema).max(200),
});

export const ToolShowAnswerSchema = z.strictObject({
  package: ToolPackageSummarySchema,
  installs: z.array(ToolInstallRowSchema),
});
export type ToolShowAnswer = z.infer<typeof ToolShowAnswerSchema>;

export const ToolAddAnswerSchema = z.strictObject({
  install: ToolInstallRowSchema,
  /** The package was stored (new) or replaced by this add. */
  packageStored: z.boolean(),
});
export type ToolAddAnswer = z.infer<typeof ToolAddAnswerSchema>;

export const ToolRemoveAnswerSchema = z.strictObject({
  project: ProjectRefSchema,
  tool: ToolNameSchema,
  install: InstallNameSchema,
  /** The install the project now uses by default, when one is left. */
  defaultNow: InstallNameSchema.optional(),
  /** Its last install was removed, so the package and its skill went too. */
  packageRemoved: z.boolean(),
});
export type ToolRemoveAnswer = z.infer<typeof ToolRemoveAnswerSchema>;

/**
 * What an add, a removal or a default change answers (202) when the writer HELD it for the owner: the change is kept and nothing in
 * effect moved, so it is neither done nor refused.
 */
export const ToolHeldAnswerSchema = z.strictObject({ held: z.literal(true), sentence: z.string().min(1) });
export type ToolHeldAnswer = z.infer<typeof ToolHeldAnswerSchema>;
export const isToolHeld = (answer: object): answer is ToolHeldAnswer => 'held' in answer;

export const ToolUseAnswerSchema = z.strictObject({
  project: ProjectRefSchema,
  tool: ToolNameSchema,
  install: InstallNameSchema,
});
export type ToolUseAnswer = z.infer<typeof ToolUseAnswerSchema>;

/**
 * The seam for the sign-in list (wave 3's `SignInRow`, `kind: 'tool' | 'mcp'`). Wave 3 had not merged when this was written, so
 * the row is this plugin's own shape; when it merges, Settings › Sign-ins reads `GET /v1/tools/sign-ins` and maps these fields
 * (`id`, `name`, `state`, `renewable`) onto its row without reading anything else of this plugin.
 */
export const ToolSignInRowSchema = z.strictObject({
  kind: z.literal('tool'),
  /** `<project id>/<tool>/<install>`: unique and stable. */
  id: z.string().min(1),
  /** `aws · work` */
  name: z.string().min(1),
  project: ProjectRefSchema,
  state: SignInStateSchema,
  expiry: ExpiryRuleSchema,
  /** The tool renews itself, so Ferretry only watches it. */
  renewable: z.boolean(),
});
export type ToolSignInRow = z.infer<typeof ToolSignInRowSchema>;
export const ToolSignInsAnswerSchema = z.strictObject({ rows: z.array(ToolSignInRowSchema) });
export type ToolSignInsAnswer = z.infer<typeof ToolSignInsAnswerSchema>;

/** `fy tool need <tool> --why …`: a ferret names a tool and the reason. Who and which project are the daemon's, never the body's. */
export const ToolNeedRequestSchema = z.strictObject({
  tool: ToolNameSchema,
  why: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .regex(/^[^\r\n]*$/u, 'one line'),
  /** Ask for the newer version of a tool the project already has (TL-5). */
  update: z.boolean().optional(),
});
export type ToolNeedRequest = z.infer<typeof ToolNeedRequestSchema>;

/**
 * What a ferret's need came to: a sentence for it to print (nothing can be asked or installed), the tool is already there, or the
 * owner has been asked (`repeat`: that ask was open already, so this need raised no second one).
 */
export const ToolNeedAnswerSchema = z.union([
  z.strictObject({ refused: z.string().min(1) }),
  z.strictObject({ installed: z.literal(true), tool: ToolNameSchema, project: ProjectRefSchema }),
  z.strictObject({ ask: z.string().regex(/^A[1-9][0-9]{0,14}$/u), repeat: z.boolean() }),
]);
export type ToolNeedAnswer = z.infer<typeof ToolNeedAnswerSchema>;

/** One `fy tool need` the owner has not answered, as the Tools page lists it under "Waiting for you": names only. */
export const ToolNeedRowSchema = z.strictObject({
  ask: z.string().regex(/^A[1-9][0-9]{0,14}$/u),
  tool: ToolNameSchema,
  project: ProjectRefSchema,
  /** The ferret that asked. */
  ferret: z.string().min(1).optional(),
  at: z.string().min(1),
  /** It asks for a newer version of a tool the project has, not for a new tool. */
  update: z.literal(true).optional(),
});
export type ToolNeedRow = z.infer<typeof ToolNeedRowSchema>;

export const ToolNeedsAnswerSchema = z.strictObject({ needs: z.array(ToolNeedRowSchema) });
export type ToolNeedsAnswer = z.infer<typeof ToolNeedsAnswerSchema>;
