/**
 * One INSTALL of a tool in one project (REG-W4a): `config/tool-installs/<project-id>.yaml`, one human-editable file per
 * project, holding every install that project has. Why one file per project and not one per install: a project's tools are
 * read together (a ferret starts with all of them, `fy tool ls` shows them together), a person editing by hand sees the
 * whole project at a glance, the default install of a tool sits beside its installs, and a removed project is one file to
 * delete. The cost is that two installs written at once share one etag, which the writer handles with `ifMatch`.
 */
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { InstallNameSchema, SecretNameSchema, ToolNameSchema } from './package.ts';

export const SIGN_IN_STATES = ['needed', 'ok', 'skipped'] as const;
export const SignInStateSchema = z.enum(SIGN_IN_STATES);
export type SignInState = z.infer<typeof SignInStateSchema>;

/** A pointer into the secret store, never a value: `${secret:AWS_PROFILE_WORK}`. */
export const SECRET_REFERENCE = /^\$\{secret:([A-Z][A-Z0-9_]{0,63})\}$/u;
export const SecretReferenceSchema = z
  .string()
  .regex(SECRET_REFERENCE, 'a pointer such as ${secret:NAME}, never a value');
export const secretReferenceTo = (name: string): string => `\${secret:${name}}`;

export const ToolInstallSchema = z.strictObject({
  /** The tool's secret slots (its variable names) → where this install's value lives in the secret store. */
  secrets: z.record(SecretNameSchema, SecretReferenceSchema),
  /** Needed until the person signs in or skips; a tool with nothing to sign in to starts `ok`. */
  signIn: SignInStateSchema,
  addedAt: InstantSchema,
  signedInAt: InstantSchema.optional(),
});
export type ToolInstall = z.infer<typeof ToolInstallSchema>;

export const ToolInstallsSchema = z.strictObject({
  /** The install a ferret of this project uses when it names none (`fy tool use`). */
  default: InstallNameSchema.optional(),
  installs: z.record(InstallNameSchema, ToolInstallSchema),
});
export type ToolInstalls = z.infer<typeof ToolInstallsSchema>;

export const ProjectToolsFileSchema = z.strictObject({ tools: z.record(ToolNameSchema, ToolInstallsSchema) });
export type ProjectToolsFile = z.infer<typeof ProjectToolsFileSchema>;

/** A project's id is a uuid, and so is the file's name. */
export const PROJECT_FILE_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** `aws · work`: how an install is written to a person. */
export const installLabel = (tool: string, install: string): string => `${tool} · ${install}`;

/**
 * The secret-store name an install's slot points at when the person names none: `<TOOL>_<INSTALL>_<SLOT>`, upper-case, so two
 * installs of one tool never share a value. `undefined` when the result is not a legal name (too long).
 */
export function defaultSecretName(tool: string, install: string, slot: string): string | undefined {
  const name = `${tool}_${install}_${slot}`.toUpperCase().replaceAll('-', '_');
  return /^[A-Z][A-Z0-9_]{0,63}$/u.test(name) ? name : undefined;
}
