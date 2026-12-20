/**
 * Update and undo (REG TL-5), per project. A tool can be updated when its package's flake is one attribute of nixpkgs: the
 * new version is the one the pinned Nix list names, and undo goes back to the exact pin before. Pure: no IO.
 */
import { z } from 'zod';
import type { ProjectToolsFile, ToolInstalls, ToolPin } from './install.ts';
import { type ToolPackage, ToolNameSchema } from './package.ts';

/** `nixpkgs#jq` or `github:NixOS/nixpkgs/<anything>#jq`: the attribute, else `undefined` (any other flake). */
const NIXPKGS_REF =
  /^(?:nixpkgs|github:nixos\/nixpkgs(?:\/[^#?]+)?)#([A-Za-z_][A-Za-z0-9_+-]*(?:\.[A-Za-z_][A-Za-z0-9_+-]*){0,4})$/iu;
export const nixpkgsAttribute = (ref: string): string | undefined => NIXPKGS_REF.exec(ref)?.[1];

export const nixpkgsRef = (rev: string, attribute?: string): string =>
  `github:NixOS/nixpkgs/${rev}${attribute === undefined ? '' : `#${attribute}`}`;

type Flake = ToolPackage['flake'];

/** The flake a pin stands for. A package that is not one nixpkgs attribute has no pins: its own flake. */
export function pinnedFlake(pkg: Pick<ToolPackage, 'flake'>, pin: ToolPin | undefined): Flake {
  const attribute = nixpkgsAttribute(pkg.flake.ref);
  return pin === undefined || attribute === undefined
    ? pkg.flake
    : { ref: nixpkgsRef(pin.rev, attribute), lock: pin.lock };
}

/**
 * What a project runs: its pin, and — after an update — the flake before it, which keeps running while the new one has not
 * built (and for good if it never does).
 */
export function projectFlakes(
  pkg: Pick<ToolPackage, 'flake'>,
  entry: Pick<ToolInstalls, 'pin' | 'previous'> | undefined,
): { readonly current: Flake; readonly before?: Flake } {
  const current = pinnedFlake(pkg, entry?.pin);
  return entry?.previous === undefined ? { current } : { current, before: pinnedFlake(pkg, entry.previous.pin) };
}

/**
 * What an edit of a project's tools file loosens: a tool being pointed at a program it was not pointed at, which is then
 * handed the install's secrets. That covers the pin AND the one before it (which runs while the pin has not built). A
 * person's own act through the daemon goes into effect; the same edit by anyone else waits for the owner. Dropping a pin,
 * which goes back to the package's own flake, is not one.
 */
export function pinLoosens(
  before: ProjectToolsFile | undefined,
  after: ProjectToolsFile | undefined,
): readonly string[] {
  const same = (a: ToolPin, b: ToolPin | undefined): boolean => a.rev === b?.rev && a.lock === b.lock;
  return Object.entries(after?.tools ?? {}).flatMap(([tool, entry]) => {
    const was = before?.tools[tool];
    return [
      ...(entry.pin === undefined || same(entry.pin, was?.pin)
        ? []
        : [`${tool} would run a different program in this project (${entry.pin.version})`]),
      ...(entry.previous?.pin === undefined || same(entry.previous.pin, was?.previous?.pin)
        ? []
        : [`${tool} would be able to fall back to a different program (${entry.previous.pin.version})`]),
    ];
  });
}

export const RevisionSchema = z.string().regex(/^[0-9a-f]{40}$/u, 'the full revision the update list names');

/** One tool of one project that can be updated, or has been. */
export const ToolUpdateRowSchema = z.strictObject({
  project: z.strictObject({ id: z.string().min(1), name: z.string().min(1) }),
  tool: ToolNameSchema,
  /** The version the project's pin is (`undefined`: Nix could not say). */
  version: z.string().optional(),
  /** What the pinned Nix list holds, when it is a different version. */
  next: z.strictObject({ version: z.string(), rev: RevisionSchema }).optional(),
  /** The revision the project is pinned to, so its build can be asked for again. */
  pinned: RevisionSchema.optional(),
  /** Present after an update: what undo goes back to. */
  undo: z.strictObject({ version: z.string().optional() }).optional(),
  /** Set after an update whose program is not built yet: the version before keeps running until it is. */
  build: z
    .union([
      z.strictObject({ state: z.literal('building') }),
      z.strictObject({ state: z.literal('failed'), sentence: z.string() }),
    ])
    .optional(),
});
export type ToolUpdateRow = z.infer<typeof ToolUpdateRowSchema>;

export const ToolUpdatesAnswerSchema = z.strictObject({
  rows: z.array(ToolUpdateRowSchema),
  /** Why new versions could not be read (offline and no list kept). The rows still say what can be undone. */
  unavailable: z.string().optional(),
});
export type ToolUpdatesAnswer = z.infer<typeof ToolUpdatesAnswerSchema>;

const ProjectText = z.string().trim().min(1).max(500);

export const ToolUpdateRequestSchema = z.strictObject({
  tool: ToolNameSchema,
  project: ProjectText.optional(),
  /** The revision the person was shown. It must still be the list's: nothing is applied that was not seen. */
  to: RevisionSchema,
});
export type ToolUpdateRequest = z.infer<typeof ToolUpdateRequestSchema>;

export const ToolUndoRequestSchema = z.strictObject({ tool: ToolNameSchema, project: ProjectText.optional() });
export type ToolUndoRequest = z.infer<typeof ToolUndoRequestSchema>;

/** What an update or an undo came to: the version the project now asks for, and the one before it. */
export const ToolMovedAnswerSchema = z.strictObject({
  project: z.strictObject({ id: z.string().min(1), name: z.string().min(1) }),
  tool: ToolNameSchema,
  version: z.string().optional(),
  from: z.string().optional(),
});
export type ToolMovedAnswer = z.infer<typeof ToolMovedAnswerSchema>;
