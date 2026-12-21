/**
 * Update and undo (REG TL-5), per project. A tool can be updated when its package's flake is one attribute of nixpkgs: the
 * new version is the one the pinned Nix list names, and undo goes back to the exact pin before. Pure: no IO.
 */
import { z } from 'zod';
import { defaultSecretName, type ProjectToolsFile, type ToolInstalls, type ToolPin } from './install.ts';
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
      ...(entry.packageRevision === was?.packageRevision
        ? []
        : [`${tool} would use a different package in this project`]),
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

const LockSchema = z.string().regex(/^sha256-[A-Za-z0-9+/]{43}=$/u);

/** One program a project can run: the flake's full address (a pin's revision is inside it) and the hash that locks it. */
export const ToolBuildSchema = z.strictObject({
  ref: z.string().min(1).max(500),
  lock: LockSchema,
  version: z.string().max(100).optional(),
});
export type ToolBuild = z.infer<typeof ToolBuildSchema>;

/**
 * What a person or an ask approves: THIS install of the tool, the exact program it runs now and the exact one it would run.
 * Applying compares all three, so an approval of something that has since changed is refused.
 */
export const ToolApprovalSchema = z.strictObject({
  install: z.string().min(1).max(200),
  from: ToolBuildSchema,
  to: ToolBuildSchema,
});
export type ToolApproval = z.infer<typeof ToolApprovalSchema>;

/** The refusal of a stale approval, wherever it is met. */
export const CHANGED_SINCE = 'This changed since you looked';

export const sameBuild = (a: Flake, b: Flake): boolean => a.ref === b.ref && a.lock === b.lock;

/** The full nixpkgs revision an address names, when it names one. */
export const revisionOf = (ref: string): string | undefined =>
  /^github:NixOS\/nixpkgs\/([0-9a-f]{40})(?:#|$)/iu.exec(ref)?.[1];

/** A program as two lines a person reads and can copy whole: its full revision (or address) and its full hash. */
export const buildWords = (build: Flake): readonly [string, string] => {
  const rev = revisionOf(build.ref);
  return [rev === undefined ? `address ${build.ref}` : `revision ${rev}`, `hash ${build.lock}`];
};

/** What an Allow changes, whole: both versions and both programs, each with its full revision and hash. */
export const updateLines = (tool: string, { from, to }: ToolApproval): readonly string[] => {
  // The word stands outside the code, so selecting the code takes the value alone.
  const program = (build: ToolBuild): readonly string[] =>
    buildWords(build).map(words => {
      const [kind, ...value] = words.split(' ');
      return `- ${kind} \`${value.join(' ')}\``;
    });
  return [
    `**${tool}: ${from.version ?? 'the version it runs now'} → ${to.version ?? 'a newer version'}**`,
    '',
    'Now:',
    ...program(from),
    '',
    'New:',
    ...program(to),
    '',
    'Only the program changes: its skill, secrets and sign-in stay, and the new program is handed the same secrets. The version before keeps running until the new one has built, and undo goes back to it.',
  ];
};

/**
 * A short mark of one approval, for the terminal: `fy tool update … --seen <mark>` says which offer the person read. It is a
 * check against change (FNV-1a), not a secret and not a signature.
 */
export const approvalMark = (approval: ToolApproval): string => {
  let hash = 0xcbf29ce484222325n;
  const text = [approval.install, approval.from.ref, approval.from.lock, approval.to.ref, approval.to.lock].join('\n');
  for (const byte of new TextEncoder().encode(text)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, '0');
};

/** `state/tools/builds.json`: every built program kept alive on disk (a Nix GC root), by what it was built from. */
export const KeptBuildsSchema = z.strictObject({
  format: z.literal(1),
  builds: z.array(
    z.strictObject({ ref: z.string(), lock: z.string(), out: z.string(), version: z.string().optional() }),
  ),
});
export type KeptBuildsFile = z.infer<typeof KeptBuildsSchema>;

/** A first install pins the complete package and skill bytes that were disclosed, by their digest. */
export const ToolInstallApprovalSchema = z.strictObject({ packageHash: z.string().regex(/^[0-9a-f]{64}$/u) });
export type ToolInstallApproval = z.infer<typeof ToolInstallApprovalSchema>;
export type ToolRequestApproval = ToolApproval | ToolInstallApproval;

/** `state/tools/approvals.json`: what each request for a newer version asked to approve, by its raise key. */
export const AskedUpdatesSchema = z.strictObject({
  format: z.literal(1),
  asks: z.array(
    z.strictObject({ key: z.string(), approval: z.union([ToolApprovalSchema, ToolInstallApprovalSchema]) }),
  ),
});
export type AskedUpdatesFile = z.infer<typeof AskedUpdatesSchema>;

/** One tool of one project that can be updated, or has been. */
export const ToolUpdateRowSchema = z.strictObject({
  project: z.strictObject({ id: z.string().min(1), name: z.string().min(1) }),
  tool: ToolNameSchema,
  /** Which install of the tool this is: a removed and re-added tool is another. */
  install: z.string().min(1).max(200),
  /** The program the project asks for now. */
  current: ToolBuildSchema,
  /** The version of the program the project asks for (`undefined`: Nix could not say). */
  version: z.string().optional(),
  /** What the pinned Nix list holds, when it is a different version. */
  next: z.strictObject({ version: z.string(), rev: RevisionSchema }).optional(),
  /** Present after an update: what undo goes back to. */
  undo: z.strictObject({ version: z.string().optional() }).optional(),
  /** Beside `build`: the version that runs meanwhile. Absent: nothing built before can run. */
  runs: z.strictObject({ version: z.string().optional() }).optional(),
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
  /** What the person was shown and approved: nothing is applied that was not seen. */
  approve: ToolApprovalSchema,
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

/** The complete program, skill and secret names, ahead of anything the ferret says. */
export const installLines = (pkg: ToolPackage): readonly string[] => {
  const code = (text: string): string => {
    const fence = '`'.repeat(Math.max(0, ...[...text.matchAll(/`+/gu)].map(match => match[0].length)) + 1);
    return `${fence} ${text} ${fence}`;
  };
  return [
    `**Install ${pkg.name}**`,
    `- address ${code(pkg.flake.ref)}`,
    `- hash ${code(pkg.flake.lock)}`,
    `- command ${code(pkg.bin ?? pkg.name)}`,
    `- skill ${code(pkg.skill)}`,
    pkg.secrets.length === 0
      ? '- needs no secrets'
      : `- secrets it can use: ${pkg.secrets.map(secret => `${code(secret.name)} from ${code(defaultSecretName(pkg.name, pkg.name, secret.name) ?? 'name too long')}`).join(', ')} (names only)`,
  ];
};
