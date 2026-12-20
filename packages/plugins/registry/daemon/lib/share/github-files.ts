import { RegistrySkillFileSchema, revealHidden } from '../../../contract/wire/shared-registry.ts';
import { GITHUB_LIMITS, GitHubIntakeError, type GitHubTree } from './github-shapes.ts';
const inside = (path: string, folder: string) => folder === '' || path.startsWith(`${folder}/`);

/** A skill subset is relative to the plugin root. Root-source marketplaces carry only the named skills. */
export function regularFiles(tree: GitHubTree, folder: string, skills?: readonly string[]): GitHubTree {
  const skillRoots = tree
    .filter(entry => inside(entry.path, folder) && entry.path.endsWith('/SKILL.md'))
    .map(entry => entry.path.slice(0, -'/SKILL.md'.length));
  const selectedRoots = skills?.map(path => [folder, path].filter(Boolean).join('/'));
  const selected = tree.filter(
    entry =>
      inside(entry.path, folder) &&
      (selectedRoots === undefined ||
        selectedRoots.some(root => inside(entry.path, root)) ||
        (folder !== '' && !skillRoots.some(root => inside(entry.path, root)))),
  );
  const invalid = selected.find(entry => !RegistrySkillFileSchema.shape.path.safeParse(entry.path).success);
  if (invalid)
    throw new GitHubIntakeError(
      'github_path_unsupported',
      `${JSON.stringify(revealHidden(invalid.path).slice(0, 240))} is an unsupported file path in this folder.`,
    );
  const link = selected.find(entry => entry.mode === '120000' || entry.mode === '160000' || entry.type === 'commit');
  if (link) throw new GitHubIntakeError('github_links_refused', `${link.path}: Links and submodules are not carried.`);
  const unsupported = selected.find(
    entry =>
      !(entry.type === 'tree' && entry.mode === '040000') &&
      !(entry.type === 'blob' && ['100644', '100755'].includes(entry.mode)),
  );
  if (unsupported)
    throw new GitHubIntakeError(
      'github_entry_unsupported',
      `${unsupported.path} has an unsupported file type or mode.`,
    );
  const files = selected.filter(entry => entry.type === 'blob');
  if (files.length === 0)
    throw new GitHubIntakeError('github_folder_empty', `${folder || 'Repository root'} is empty.`);
  if (files.length > GITHUB_LIMITS.files)
    throw new GitHubIntakeError(
      'github_folder_limit',
      `${folder || 'Repository root'} has ${files.length} files; the limit is ${GITHUB_LIMITS.files} files.`,
    );
  const unmeasured = files.find(file => file.size === undefined);
  if (unmeasured)
    throw new GitHubIntakeError('github_file_size_unknown', `${unmeasured.path} has no verified file size.`);
  const large = files.find(file => (file.size ?? 0) > GITHUB_LIMITS.fileBytes);
  if (large)
    throw new GitHubIntakeError(
      'github_file_limit',
      `${large.path} is ${large.size} bytes; the limit is ${GITHUB_LIMITS.fileBytes} bytes per file.`,
    );
  const size = files.reduce((sum, file) => sum + (file.size ?? 0), 0);
  if (size > GITHUB_LIMITS.folderBytes)
    throw new GitHubIntakeError(
      'github_folder_limit',
      `${folder || 'Repository root'} is ${size} bytes; the limit is ${GITHUB_LIMITS.folderBytes} bytes per folder.`,
    );
  return files;
}
