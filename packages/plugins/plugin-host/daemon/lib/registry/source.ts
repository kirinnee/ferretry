import {
  holdsCredential,
  type RegistryPartProvider,
  type RegistryApprovedPart,
} from '@ferretry/plugin-registry/contract';
import { PluginHostIdSchema, type PluginPackage } from '../../../contract/index.ts';
import { contentHash, utf8Text, CODE_INPUT } from '../files.ts';
import type { SourceFolders, ApprovedCopies, ApprovalRecord } from '../ports.ts';
import {
  checkedPluginPackage,
  privatePluginPath,
  pluginPackageReview,
  refusePlugin,
  type PackageChecks,
} from './package.ts';

interface ApprovedSourceDeps extends PackageChecks {
  readonly folders: SourceFolders;
  readonly copies: ApprovedCopies;
  readonly approvals: ApprovalRecord;
  readonly installed: (id: string) => Promise<RegistryApprovedPart | undefined>;
  readonly imports: (path: string, content: string) => readonly string[];
}

/** Resolve relative imports against exactly the files that will leave, including Bun's ordinary extension resolution. */
function carriedImport(from: string, specifier: string, names: ReadonlySet<string>): boolean {
  const parts = from.split('/').slice(0, -1);
  for (const part of specifier.split('/')) {
    if (part === '..') {
      if (parts.length === 0) return false;
      parts.pop();
    } else if (part !== '.' && part !== '') parts.push(part);
  }
  const path = parts.join('/');
  return ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '/index.ts', '/index.tsx', '/index.js'].some(
    suffix => names.has(`${path}${suffix}`),
  );
}

/** Only the immutable copy the owner approved may leave. Editable source, state and downloaded plugins never do. */
export async function approvedPluginSource(
  id: string,
  deps: ApprovedSourceDeps,
): ReturnType<NonNullable<RegistryPartProvider['source']>> {
  if (!PluginHostIdSchema.safeParse(id).success) return refusePlugin('Name a locally added plugin id.');
  if ((await deps.context(id)).inTreeIds.has(id)) return refusePlugin(`${id}: built-in plugins cannot be republished.`);
  const installed = await deps.installed(id);
  if (installed !== undefined)
    return refusePlugin(
      `${id}: this plugin came from ${installed.provenance.source === 'registry' ? installed.provenance.registryName : installed.provenance.namespace}. Share its original source instead.`,
    );
  const approved = (await deps.approvals.all())[id];
  const editable = await deps.folders.read(id);
  if (
    approved === undefined ||
    editable?.ok !== true ||
    (await contentHash(editable.files, deps.sha256)) !== approved.hash
  )
    return refusePlugin(`${id}: Approve your changes first in Settings › Plugins.`);
  const source = await deps.copies.read(id, approved.hash, { strict: true });
  if (source === undefined || (await contentHash(source, deps.sha256)) !== approved.hash)
    return refusePlugin(`${id}: its approved copy changed or is missing. Approve your changes first.`);
  const files: PluginPackage['files'] = [];
  const problems: { subject: string; reason: string }[] = [];
  const warnings: { code: 'personal-path' | 'possible-secret'; text: string }[] = [];
  for (const [path, bytes] of [...source].sort(([a], [b]) => a.localeCompare(b))) {
    if (privatePluginPath(path)) {
      problems.push({
        subject: path,
        reason: 'State, settings, secrets, dependencies and dotfiles stay on this machine.',
      });
      continue;
    }
    const text = utf8Text(bytes);
    if (holdsCredential(new TextDecoder().decode(bytes)))
      return refusePlugin(`${path}: a known credential shape was found. Remove it before publishing.`);
    if (text !== undefined)
      for (const [line, content] of text.split('\n').entries()) {
        if (/\/(?:home|Users)\/[^/\s]+\/|[A-Za-z]:\\Users\\[^\\\s]+\\/u.test(content))
          warnings.push({
            code: 'personal-path',
            text: `${path}:${line + 1} names a person's folder. Review it before sharing.`,
          });
        if (/\b(?:secret|token|password|credential)s?\b/iu.test(content))
          warnings.push({
            code: 'possible-secret',
            text: `${path}:${line + 1} mentions a secret or credential. Check that it carries no private value.`,
          });
      }
    if (text !== undefined) files.push({ path, encoding: 'text', content: text, size: bytes.length });
    else {
      let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      files.push({ path, encoding: 'base64', content: btoa(binary), size: bytes.length });
    }
  }
  const names = new Set(files.map(file => file.path));
  for (const file of files) {
    await deps.pause();
    if (file.encoding !== 'text' || !CODE_INPUT.test(file.path) || !/\.[cm]?[jt]sx?$/iu.test(file.path)) continue;
    for (const specifier of deps.imports(file.path, file.content)) {
      if (
        file.path === 'manifest.ts' &&
        (specifier === '@ferretry/kernel/manifest' || specifier === '@ferretry/kernel')
      )
        continue;
      if (specifier.startsWith('node:') || specifier === 'bun' || specifier.startsWith('bun:')) continue;
      if (specifier.startsWith('.') && carriedImport(file.path, specifier, names)) continue;
      return refusePlugin(
        `${file.path}: import ${JSON.stringify(specifier)} is not carried by this plugin. Bundle it first.`,
      );
    }
  }
  const checked = await checkedPluginPackage({ id, files }, deps);
  return {
    part: { id: 'plugin', kind: 'plugin', name: id, payload: checked.pkg },
    summary: checked.manifest.describe,
    publishedAt: approved.approvedAt,
    review: [
      ...(await pluginPackageReview(checked.pkg, checked.files, deps.sha256, checked.manifest.loadsCodeAtRunTime)),
      { label: 'Where it hooks in', text: checked.manifest.hookPoints.join('\n') || 'none', document: false },
    ],
    warnings,
    problems,
  };
}
