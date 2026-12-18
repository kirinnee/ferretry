import { readConfigText } from '@ferretry/std/yaml';
import { MAX_SKILL_FILES, type SkillFile, type ToolPackage, ToolPackageSchema } from '../../contract/index.ts';

/** The file a package folder is described by. */
const PACKAGE_FILE = 'tool.yaml';

/** What a package folder is read through: the CLI's disk adapter, or a double. */
export interface PackageFolder {
  /** Whether `path` is a folder. */
  isFolder(path: string): Promise<boolean>;
  /** A file's text, or `undefined` when there is none. */
  text(path: string): Promise<string | undefined>;
  /** Every plain file under `folder` as relative paths with their text; `refused` says why a folder cannot be read whole. */
  files(folder: string): Promise<{ readonly files: readonly SkillFile[] } | { readonly refused: string }>;
}

export type PackageRead =
  | { readonly ok: true; readonly manifest: ToolPackage; readonly skill: readonly SkillFile[] }
  | { readonly ok: false; readonly sentence: string };

const join = (folder: string, name: string): string => `${folder.replace(/\/+$/u, '')}/${name}`;

/** Reads a package folder: `tool.yaml`, checked, and the skill folder it names. Never throws; a fault is a sentence. */
export async function readPackageFolder(disk: PackageFolder, folder: string): Promise<PackageRead> {
  const text = await disk.text(join(folder, PACKAGE_FILE));
  if (text === undefined) return { ok: false, sentence: `${folder} has no ${PACKAGE_FILE}` };
  const read = readConfigText(text);
  if (!read.ok)
    return {
      ok: false,
      sentence: `${PACKAGE_FILE} is not usable YAML: ${read.errors[0]?.message ?? 'it does not parse'}`,
    };
  const parsed = ToolPackageSchema.safeParse(read.read.value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      sentence: `${PACKAGE_FILE}: ${issue?.path.join('.') || 'the file'} ${issue?.message ?? 'is not usable'}`,
    };
  }
  const skillFolder = join(folder, parsed.data.skill);
  if (!(await disk.isFolder(skillFolder)))
    return { ok: false, sentence: `${PACKAGE_FILE} names the skill folder ${parsed.data.skill}, and there is none` };
  const skill = await disk.files(skillFolder);
  if ('refused' in skill) return { ok: false, sentence: skill.refused };
  if (skill.files.length > MAX_SKILL_FILES)
    return { ok: false, sentence: `the skill holds more than ${String(MAX_SKILL_FILES)} files` };
  return { ok: true, manifest: parsed.data, skill: skill.files };
}
