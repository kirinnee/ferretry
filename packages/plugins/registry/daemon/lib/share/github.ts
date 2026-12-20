/** Reads only: no git process, archive extraction, install, or execution. The installer consumes a later review. */
import {
  GitHubListSchema,
  GitHubFolderSchema,
  GitHubPinSchema,
  type GitHubListRequest,
  type GitHubReadRequest,
} from '../../../contract/github.ts';
import { RegistrySkillSchema, type RegistrySkillFile } from '../../../contract/wire/shared-registry.ts';
import { revealHidden } from '../../../contract/wire/shared-registry-review.ts';
import {
  CommitResponseSchema,
  TreeResponseSchema,
  MarketplaceSchema,
  GITHUB_LIMITS,
  GitHubIntakeError,
  publicSource,
  marketplaceEntry,
  regularFiles,
} from './github-shapes.ts';
import type { z } from 'zod';

export interface GitHubReadPort {
  text(url: string, maxBytes: number, deadline: number): Promise<string>;
}
interface Budget {
  remaining: number;
  readonly deadline: number;
}
const rawUrl = (repository: string, commit: string, path: string) =>
  `https://raw.githubusercontent.com/${repository}/${commit}/${path.split('/').map(encodeURIComponent).join('/')}`;
const apiUrl = (repository: string, path: string) => `https://api.github.com/repos/${repository}/${path}`;
const unsigned = {
  code: 'unsigned-public-source' as const,
  text: 'Not signed by a person. From a public GitHub repository.',
};

export class GitHubIntake {
  constructor(
    private readonly reader: GitHubReadPort,
    private readonly now: () => number,
  ) {}

  async resolve(repository: string, ref?: string) {
    const budget = this.#budget();
    const value = await this.#json(
      CommitResponseSchema,
      apiUrl(repository, `commits/${encodeURIComponent(ref ?? 'HEAD')}`),
      budget,
    );
    return GitHubPinSchema.parse({
      repository,
      commit: value.sha,
      committedAt: value.commit.committer.date,
      signedByPerson: false,
    });
  }

  async list(request: GitHubListRequest) {
    const budget = this.#budget();
    const tree = await this.#tree(request.repository, request.commit, budget);
    if (request.kind === 'skills') {
      const entries = tree
        .filter(file => file.path === 'SKILL.md' || file.path.endsWith('/SKILL.md'))
        .map(file => {
          const path = file.path === 'SKILL.md' ? '' : file.path.slice(0, -'/SKILL.md'.length);
          regularFiles(tree, path);
          return {
            name: path.split('/').at(-1) || request.repository.split('/')[1],
            kind: 'skill' as const,
            repository: request.repository,
            commit: request.commit,
            path,
            source: publicSource(request.repository, request.commit, path),
          };
        });
      return GitHubListSchema.parse({
        repository: request.repository,
        commit: request.commit,
        signedByPerson: false,
        entries,
        unavailable: [],
      });
    }
    const file = tree.find(entry => entry.path === '.claude-plugin/marketplace.json');
    if (file?.type !== 'blob' || !['100644', '100755'].includes(file.mode))
      throw new GitHubIntakeError(
        'github_marketplace_missing',
        'This commit has no regular .claude-plugin/marketplace.json file.',
      );
    const marketplace = await this.#json(
      MarketplaceSchema,
      rawUrl(request.repository, request.commit, file.path),
      budget,
    );
    const entries = [];
    const unavailable = [];
    for (const plugin of marketplace.plugins) {
      try {
        const entry = marketplaceEntry(plugin.name, plugin.source, request.repository, request.commit);
        if (entry.repository === request.repository && entry.commit === request.commit) regularFiles(tree, entry.path);
        entries.push(entry);
      } catch (error) {
        unavailable.push({
          name: plugin.name,
          reason: error instanceof GitHubIntakeError ? error.message : 'This plugin names an unsafe folder.',
        });
      }
    }
    return GitHubListSchema.parse({
      repository: request.repository,
      commit: request.commit,
      signedByPerson: false,
      entries,
      unavailable,
    });
  }

  async read(request: GitHubReadRequest) {
    const budget = this.#budget();
    const tree = await this.#tree(request.repository, request.commit, budget);
    const selected = regularFiles(tree, request.path);
    const prefix = request.path === '' ? '' : `${request.path}/`;
    const files: RegistrySkillFile[] = [];
    let total = 0;
    for (const file of selected) {
      const content = await this.#text(
        rawUrl(request.repository, request.commit, file.path),
        GITHUB_LIMITS.fileBytes,
        budget,
      );
      const size = new TextEncoder().encode(content).length;
      total += size;
      if (size !== file.size || total > GITHUB_LIMITS.folderBytes)
        throw new GitHubIntakeError(
          'github_file_mismatch',
          'The folder does not match its pinned tree or exceeds the download limit.',
        );
      files.push({ path: file.path.slice(prefix.length), content });
    }
    if (request.kind === 'skill') RegistrySkillSchema.parse({ files });
    files.sort((a, b) => (a.path === 'SKILL.md' ? -1 : b.path === 'SKILL.md' ? 1 : a.path.localeCompare(b.path, 'en')));
    return GitHubFolderSchema.parse({
      source: publicSource(request.repository, request.commit, request.path),
      kind: request.kind,
      files,
      review: files.map(file => ({
        label: `Skill file ${file.path}`,
        text: revealHidden(file.content),
        document: true,
      })),
      warnings: [unsigned],
    });
  }

  #budget(): Budget {
    return { remaining: GITHUB_LIMITS.totalBytes, deadline: this.now() + GITHUB_LIMITS.timeoutMs };
  }
  async #text(url: string, maxBytes: number, budget: Budget): Promise<string> {
    if (this.now() >= budget.deadline || budget.remaining <= 0)
      throw new GitHubIntakeError(
        'github_download_limit',
        'The download exceeded its time or size limit. Nothing was written.',
      );
    const text = await this.reader.text(url, Math.min(maxBytes, budget.remaining), budget.deadline);
    const size = new TextEncoder().encode(text).length;
    budget.remaining -= size;
    if (size > maxBytes || budget.remaining < 0 || this.now() >= budget.deadline)
      throw new GitHubIntakeError(
        'github_download_limit',
        'The download exceeded its time or size limit. Nothing was written.',
      );
    return text;
  }
  async #json<T>(schema: z.ZodType<T>, url: string, budget: Budget): Promise<T> {
    const text = await this.#text(url, GITHUB_LIMITS.metadataBytes, budget);
    try {
      return schema.parse(JSON.parse(text));
    } catch {
      throw new GitHubIntakeError(
        'github_document_invalid',
        'GitHub returned an incomplete or unsupported document. Nothing was written.',
      );
    }
  }
  async #tree(repository: string, commit: string, budget: Budget) {
    return (await this.#json(TreeResponseSchema, apiUrl(repository, `git/trees/${commit}?recursive=1`), budget)).tree;
  }
}
