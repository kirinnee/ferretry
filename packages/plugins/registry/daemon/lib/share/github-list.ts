import { GitHubListSchema, GITHUB_LIST_MAX_ITEMS, type GitHubListRequest } from '../../../contract/github.ts';
import { revealHidden } from '../../../contract/wire/shared-registry.ts';
import { GitHubIntakeError, type GitHubTree, type Marketplace } from './github-shapes.ts';
import { MarketplacePluginSchema, publicSource, marketplaceEntry, historyFields } from './github-sources.ts';
import { regularFiles } from './github-files.ts';
const reason = (error: unknown): string => {
  const text =
    error instanceof GitHubIntakeError ? error.message : 'This item has an invalid name, source or skill folder.';
  return text.length <= 500 ? text : `${text.slice(0, 240)}...${text.slice(-257)}`;
};

/** A bad item is unavailable; the other items in a public list remain usable. */
export async function githubList(
  request: GitHubListRequest,
  tree: GitHubTree,
  marketplace: () => Promise<Marketplace>,
  confirmed: (repository: string, commit: string) => boolean,
) {
  const entries = [];
  const unavailable = [];
  let total: number;
  if (request.kind === 'skills') {
    const candidates = tree.filter(file => file.path === 'SKILL.md' || file.path.endsWith('/SKILL.md'));
    total = candidates.length;
    for (const file of candidates.slice(0, GITHUB_LIST_MAX_ITEMS)) {
      const path = file.path === 'SKILL.md' ? '' : file.path.slice(0, -'/SKILL.md'.length);
      const name = path.split('/').at(-1) || request.repository.split('/')[1] || request.repository;
      try {
        regularFiles(tree, path);
        const entry = {
          name,
          kind: 'skill' as const,
          repository: request.repository,
          commit: request.commit,
          path,
          source: publicSource(request.repository, request.commit, path),
          ...historyFields(request.repository),
        };
        entries.push(GitHubListSchema.shape.entries.element.parse(entry));
      } catch (error) {
        unavailable.push({ name: revealHidden(name).slice(0, 256), reason: reason(error) });
      }
    }
  } else {
    const file = tree.find(entry => entry.path === '.claude-plugin/marketplace.json');
    if (file?.type !== 'blob' || !['100644', '100755'].includes(file.mode))
      throw new GitHubIntakeError(
        'github_marketplace_missing',
        'This commit has no regular .claude-plugin/marketplace.json file.',
      );
    const list = await marketplace();
    total = list.total;
    for (const [index, raw] of list.plugins.entries()) {
      const name =
        raw !== null && typeof raw === 'object' && 'name' in raw && typeof raw.name === 'string'
          ? revealHidden(raw.name).slice(0, 256) || `Entry ${index + 1}`
          : `Entry ${index + 1}`;
      try {
        const plugin = MarketplacePluginSchema.parse(raw);
        const entry = marketplaceEntry(plugin.name, plugin.source, request.repository, request.commit, plugin.skills);
        if (entry.repository === request.repository && entry.commit === request.commit)
          regularFiles(tree, entry.path, entry.skills);
        entries.push(entry);
      } catch (error) {
        unavailable.push({ name, reason: reason(error) });
      }
    }
  }
  return GitHubListSchema.parse({
    repository: request.repository,
    commit: request.commit,
    signedByPerson: false,
    entries: entries.map(entry => ({
      ...entry,
      ...historyFields(entry.repository, confirmed(entry.repository, entry.commit)),
    })),
    unavailable,
    total,
    truncated: total > GITHUB_LIST_MAX_ITEMS,
    ...(total > GITHUB_LIST_MAX_ITEMS
      ? { note: `Showing the first ${GITHUB_LIST_MAX_ITEMS} of ${total} entries.` }
      : {}),
  });
}
