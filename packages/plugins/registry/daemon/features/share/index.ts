import type { Clock, FetchPort } from '@ferretry/kernel/contract';
import { HttpGitHubReader } from '../../adapters/github-reader.ts';
import { GitHubIntake } from '../../lib/share/github.ts';
import { GitHubPinLedger } from '../../lib/share/github-pins.ts';
import { githubRoutes } from './routes.ts';

export function buildGitHubRoutes(kernel: { readonly fetch: FetchPort; readonly clock: Clock }) {
  return githubRoutes(
    new GitHubIntake(
      new HttpGitHubReader(kernel.fetch, kernel.clock),
      () => kernel.clock.nowMs(),
      new GitHubPinLedger(),
    ),
  );
}
