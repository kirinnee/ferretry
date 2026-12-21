import { publicSource } from './github-sources.ts';
import { regularFiles } from './github-files.ts';
import { githubList } from './github-list.ts';
import { GitHubPinLedger } from './github-pins.ts';
import { resolveGitHub, confirmGitHubHistory } from './github-history.ts';
/** Reads only: no git process, archive extraction, install, or execution. The installer consumes a later review. */
import { GitHubFolderSchema, type GitHubListRequest, type GitHubReadRequest } from '../../../contract/github.ts';
import { RegistrySkillSchema, type RegistrySkillFile } from '../../../contract/wire/shared-registry.ts';
import { revealHidden } from '../../../contract/wire/shared-registry-review.ts';
import { TreeResponseSchema, MarketplaceSchema, GITHUB_LIMITS, GitHubIntakeError } from './github-shapes.ts';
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
const apiUrl = (repository: string, path: string) =>
  `https://api.github.com/repos/${repository}${path === '' ? '' : `/${path}`}`;
const unsigned = {
  code: 'unsigned-public-source' as const,
  text: 'Not signed by a person. From a public GitHub repository.',
};

export class GitHubIntake {
  constructor(
    private readonly reader: GitHubReadPort,
    private readonly now: () => number,
    private readonly pins = new GitHubPinLedger(),
  ) {}

  async resolve(repository: string, ref?: string) {
    const budget = this.#budget();
    const pin = await resolveGitHub(repository, ref, (schema, path) =>
      this.#json(schema, apiUrl(repository, path), budget),
    );
    this.pins.remember(repository, pin.commit);
    return pin;
  }

  async list(request: GitHubListRequest) {
    const budget = this.#budget();
    const tree = await this.#tree(request.repository, request.commit, budget);
    return await githubList(
      request,
      tree,
      () =>
        this.#json(
          MarketplaceSchema,
          rawUrl(request.repository, request.commit, '.claude-plugin/marketplace.json'),
          budget,
        ),
      (repository, commit) => this.pins.has(repository, commit),
    );
  }

  async read(request: GitHubReadRequest) {
    const budget = this.#budget();
    if (!this.pins.has(request.repository, request.commit)) {
      await confirmGitHubHistory(request.repository, request.commit, (schema, path) =>
        this.#json(schema, apiUrl(request.repository, path), budget),
      );
      this.pins.remember(request.repository, request.commit);
    }
    const tree = await this.#tree(request.repository, request.commit, budget);
    const selected = regularFiles(tree, request.path, request.skills);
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
      repositoryHistory: 'confirmed',
      source: publicSource(request.repository, request.commit, request.path),
      kind: request.kind,
      files,
      review: files.map(file => ({
        label: `Skill file ${file.path}${selected.some(entry => entry.path === `${prefix}${file.path}` && entry.mode === '100755') ? ' (executable in source)' : ''}`,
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
    const value = await this.#json(TreeResponseSchema, apiUrl(repository, `git/trees/${commit}?recursive=1`), budget);
    if (value.truncated)
      throw new GitHubIntakeError(
        'github_tree_truncated',
        'GitHub returned an incomplete tree; choose a smaller repository.',
      );
    if (value.tree.length > GITHUB_LIMITS.entries)
      throw new GitHubIntakeError(
        'github_tree_limit',
        `This repository has ${value.tree.length} tree entries; the limit is ${GITHUB_LIMITS.entries}.`,
      );
    return value.tree;
  }
}
