/** Public installation uses the same pinned GitHub intake with the kernel's guarded HTTPS transport. */
import type { PublicWebPort } from '@ferretry/kernel/contract';
import { GITHUB_HOSTS } from '../../contract/github.ts';
import type { GitHubReadPort } from '../lib/share/github.ts';
import { GitHubIntakeError } from '../lib/share/github-shapes.ts';

export class PublicGitHubReader implements GitHubReadPort {
  constructor(
    private readonly web: PublicWebPort,
    private readonly now: () => number,
  ) {}
  async text(url: string, maxBytes: number, deadline: number): Promise<string> {
    const timeoutMs = Math.min(30_000, deadline - this.now());
    if (timeoutMs <= 0) throw new Error('The GitHub download ran out of time.');
    const answer = await this.web.get(url, {
      maxBytes,
      maxHeaderBytes: 16_384,
      timeoutMs,
      allowedHosts: GITHUB_HOSTS,
      accept: 'application/vnd.github+json, text/plain',
    });
    if (answer.status === 404 && answer.url === new URL(url).href)
      throw new GitHubIntakeError('github_not_found', 'This public GitHub commit or file could not be found.', 404);
    if (answer.status !== 200 || answer.url !== new URL(url).href)
      throw new Error('GitHub did not return the requested pinned file.');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(answer.body);
  }
}
