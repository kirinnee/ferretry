import { RegistryItemRefusal, holdsCredential, type RegistryReviewEntry } from '@ferretry/plugin-registry/contract';
import { PluginPackageSchema, type PluginPackage } from '../../../contract/registry.ts';
import { PLUGIN_TRUST_SENTENCE } from '../../../contract/index.ts';
import { contentHash, overLimit, plainRelativePath, toHex, utf8Text, type FileSet, type Sha256 } from '../files.ts';
import { checkAddedManifest, type ManifestContext } from '../manifest.ts';
import { readManifest } from '../manifest-source.ts';
import { sourceProblem, type Pause } from '../source-checks.ts';

export const refusePlugin = (message: string): never => {
  throw new RegistryItemRefusal('registry_install_conflict', message);
};

/** The same exclusions apply to the publisher and recipient, including at any nested level. */
export function privatePluginPath(path: string): boolean {
  return (
    path.split('/').some(part => part.startsWith('.') || part.toLowerCase() === 'node_modules') ||
    /^(?:state|settings|secrets|config)(?:\/|$)/iu.test(path) ||
    path.toLowerCase() === 'plugin.yaml'
  );
}

export interface PackageChecks {
  readonly context: (id: string) => ManifestContext | Promise<ManifestContext>;
  readonly sha256: Sha256;
  readonly pause: Pause;
}

/** One parser shared by check and prepare. Nothing is evaluated, downloaded, built, or written. */
export async function checkedPluginPackage(value: unknown, deps: PackageChecks) {
  const parsed = PluginPackageSchema.safeParse(value);
  if (!parsed.success) return refusePlugin('This plugin package has an invalid id, file, encoding or size.');
  const pkg = parsed.data;
  const files = new Map<string, Uint8Array>();
  const names = new Set<string>();
  for (const file of pkg.files) {
    if (holdsCredential(file.path))
      return refusePlugin('A plugin file name contains a known credential shape. Rename it before sharing.');
    if (
      !plainRelativePath(file.path) ||
      file.path.split('/').length > 16 ||
      !file.path
        .split('/')
        .every(
          part =>
            /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/u.test(part) &&
            part.length <= 255 &&
            !part.endsWith('.') &&
            !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part),
        )
    )
      return refusePlugin(`${file.path}: this is not a portable plugin file name.`);
    if (privatePluginPath(file.path))
      return refusePlugin(
        `${file.path}: state, settings, secrets, dependencies and dotfiles cannot travel with a plugin.`,
      );
    const name = file.path.toLowerCase();
    if (names.has(name)) return refusePlugin(`${file.path}: a file name occurs twice, including letter case.`);
    names.add(name);
    let bytes: Uint8Array;
    if (file.encoding === 'text') bytes = new TextEncoder().encode(file.content);
    else {
      try {
        const binary = atob(file.content);
        if (btoa(binary) !== file.content) return refusePlugin(`${file.path}: base64 must use its canonical spelling.`);
        bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
      } catch {
        return refusePlugin(`${file.path}: invalid base64.`);
      }
      if (utf8Text(bytes) !== undefined)
        return refusePlugin(`${file.path}: text must be carried as text so every line can be reviewed.`);
    }
    if (bytes.length !== file.size) return refusePlugin(`${file.path}: its declared size does not match its bytes.`);
    if (holdsCredential(new TextDecoder().decode(bytes)))
      return refusePlugin(`${file.path}: a known credential shape was found. Remove it before sharing this plugin.`);
    files.set(file.path, bytes);
  }
  for (const name of names) {
    const parts = name.split('/');
    for (let i = 1; i < parts.length; i++)
      if (names.has(parts.slice(0, i).join('/'))) return refusePlugin(`${name}: a file is also used as a folder.`);
  }
  const limit = overLimit(
    files.size,
    Math.max(...[...files.values()].map(bytes => bytes.length)),
    [...files.values()].reduce((sum, bytes) => sum + bytes.length, 0),
  );
  if (limit !== undefined) return refusePlugin(limit);
  const problem = await sourceProblem(files, deps.pause);
  if (problem !== undefined) return refusePlugin(problem);
  const source = files.get('manifest.ts');
  if (source === undefined) return refusePlugin('manifest.ts is missing: every plugin starts from one.');
  const read = readManifest(new TextDecoder().decode(source));
  if (!read.ok) return refusePlugin(`manifest.ts could not be read as data: ${read.error}`);
  const manifest = checkAddedManifest(read.manifest, await deps.context(pkg.id));
  if (!manifest.ok) return refusePlugin(manifest.problems.join('; '));
  if (!files.has('daemon/index.ts') && !files.has('app/index.ts'))
    return refusePlugin('A plugin needs daemon/index.ts or app/index.ts.');
  return { pkg, files: files as FileSet, manifest: manifest.manifest, hash: await contentHash(files, deps.sha256) };
}

/** Text is shown in full; an opaque image or font has its exact byte count and content digest. */
const RUNTIME_PLUGIN_REVIEW =
  'This plugin loads code while it runs. Ferretry cannot check whether everything it needs is inside.';

export async function pluginPackageReview(
  pkg: PluginPackage,
  files: FileSet,
  sha256: Sha256,
  loadsCodeAtRunTime = false,
): Promise<RegistryReviewEntry[]> {
  const entries: RegistryReviewEntry[] = [{ label: 'Plugin code', text: PLUGIN_TRUST_SENTENCE, document: false }];
  if (loadsCodeAtRunTime)
    entries.push({ label: 'Code loaded at run time', text: RUNTIME_PLUGIN_REVIEW, document: false });
  for (const file of pkg.files)
    entries.push({
      label: file.path,
      text:
        file.encoding === 'text'
          ? file.content
          : `${file.size} bytes · SHA-256 ${toHex(await sha256(files.get(file.path)!))} · ${file.encoding}\n${file.content}`,
      document: file.encoding === 'text',
    });
  return entries;
}
