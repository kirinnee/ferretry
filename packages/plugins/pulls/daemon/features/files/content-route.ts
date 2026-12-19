import {
  ApiError,
  type CallContext,
  decodeParameter,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  CONTENT_SIDES,
  type ContentSide,
  isReadablePath,
  MAX_CONTENT_BYTES,
  MAX_PULL_FILES,
  PULLS_CODES,
  type PullContentAnswer,
  PullContentAnswerSchema,
} from '../../../contract/index.ts';
import { parseRepoSegment } from '../../../contract/repo-segment.ts';
import type { GithubClient } from '../../adapters/github/client.ts';
import { failWith, onlyParameters } from '../ci/routes.ts';
import type { PullsServices } from '../../routes.ts';
import { resolveTarget } from './target.ts';

const SHA = /^[0-9a-f]{40,64}$/u;
const PER_PAGE = 100;
const MAX_PAGES = MAX_PULL_FILES / PER_PAGE;

const param = (call: CallContext, name: string): string => decodeParameter(call.params.get(name) ?? '') ?? '';
const query = (call: CallContext, name: string): string => {
  const first = call.request.query.get(name)?.[0];
  return typeof first === 'string' ? first : '';
};

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

/** What GitHub's contents answer says, as an answer of ours; the file's text is read once, here, and bounded. */
function shapeContent(body: unknown): PullContentAnswer {
  const file = record(body);
  if (file === undefined || file.type !== 'file') return { kind: 'unreadable' };
  const size =
    typeof file.size === 'number' && Number.isSafeInteger(file.size) && file.size >= 0 ? file.size : undefined;
  if (size === undefined) return { kind: 'unreadable' };
  // GitHub sends no inline text past 1 MiB (`content` is empty); a file over our bound is never decoded.
  if (size > MAX_CONTENT_BYTES) return { kind: 'too_large', size };
  if (file.encoding !== 'base64' || typeof file.content !== 'string') return { kind: 'unreadable' };
  const bytes = Buffer.from(file.content, 'base64');
  if (bytes.byteLength > MAX_CONTENT_BYTES) return { kind: 'too_large', size: bytes.byteLength };
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { kind: 'unreadable' };
  }
  const sha = typeof file.sha === 'string' && /^[0-9a-f]{7,64}$/u.test(file.sha) ? file.sha : '';
  return { kind: 'text', text, sha };
}

async function commitOf(
  github: GithubClient,
  scope: { project: string; account: Parameters<GithubClient['get']>[0]['account'] },
  base: string,
  number: number,
  side: ContentSide,
): Promise<string> {
  const reading = (path: string) => ({ ...scope, path });
  const pull = await github.get(reading(`${base}/pulls/${number}`));
  if (!pull.ok) return failWith(pull.error);
  const body = record(pull.value.body);
  const head = record(body?.head)?.sha;
  const tip = record(body?.base)?.sha;
  if (typeof head !== 'string' || !SHA.test(head) || typeof tip !== 'string' || !SHA.test(tip))
    throw new ApiError(502, 'GitHub answered with an error', PULLS_CODES.github);
  return side === 'head' ? head : tip;
}

/**
 * `GET /v1/pulls/:project/:repo/:number/content?side=base|head&path=<file>`: one Markdown file of the PR at its base
 * commit (GitHub's `base.sha`; the real seam refuses a `compare/a...b` path, so the merge base is not asked for) or
 * its head commit, as text or the reason there is none. The repository must be one the project holds. The old
 * side may only name a file the PR changes (by its new or its previous name); the head side may name any Markdown file at
 * the head commit, because a file the PR did not change is opened from the tree. A conditional read: an unchanged file
 * answers from the cache (`304`) and costs no rate limit.
 */
export const contentRoute =
  (services: PullsServices): RouteHandler =>
  async call => {
    onlyParameters(call.request, ['side', 'path']);
    const named = parseRepoSegment(param(call, 'repo'));
    const repo = named === undefined ? undefined : ({ provider: 'github', ...named } as const);
    const number = Number(param(call, 'number'));
    const side = query(call, 'side');
    const path = query(call, 'path');
    if (repo === undefined || !Number.isSafeInteger(number) || number < 1)
      throw new ApiError(400, 'that is not a repository and pull request number', PULLS_CODES.refused);
    if (!(CONTENT_SIDES as readonly string[]).includes(side))
      throw new ApiError(400, 'side is base or head', PULLS_CODES.refused);
    if (!isReadablePath(path)) throw new ApiError(400, 'that is not a Markdown file path', PULLS_CODES.refused);
    const target = await resolveTarget(services, param(call, 'project'), repo);
    if (!target.ok) throw new ApiError(target.status, target.message, target.code);
    const scope = { project: target.project, account: target.account };
    const root = `/repos/${repo.owner}/${repo.name}`;

    if (side === 'base') {
      const files = await services.github.getAll(
        { ...scope, path: `${root}/pulls/${number}/files?per_page=${PER_PAGE}` },
        MAX_PAGES,
      );
      if (!files.ok) return failWith(files.error);
      const changed = files.value.items.some(item => {
        const entry = record(item);
        return entry?.filename === path || entry?.previous_filename === path;
      });
      if (!changed) throw new ApiError(404, 'this pull request does not change that file', PULLS_CODES.notFound);
    }

    const commit = await commitOf(services.github, scope, root, number, side as ContentSide);
    const encoded = path.split('/').map(encodeURIComponent).join('/');
    const read = await services.github.get({ ...scope, path: `${root}/contents/${encoded}?ref=${commit}` });
    if (!read.ok) {
      if (read.error.code === PULLS_CODES.notFound)
        return jsonResponse(PullContentAnswerSchema.parse({ kind: 'absent' }));
      return failWith(read.error);
    }
    return jsonResponse(PullContentAnswerSchema.parse(shapeContent(read.value.body)));
  };
