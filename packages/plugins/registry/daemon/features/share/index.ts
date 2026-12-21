import type { Clock, PublicWebPort } from '@ferretry/kernel/contract';
import { PublicGitHubReader } from '../../adapters/public-github-reader.ts';
import { GitHubIntake } from '../../lib/share/github.ts';
import { GitHubPinLedger } from '../../lib/share/github-pins.ts';
import { githubRoutes } from './routes.ts';

export function buildGitHubRoutes(kernel: { readonly publicWeb: PublicWebPort; readonly clock: Clock }) {
  return githubRoutes(
    new GitHubIntake(
      new PublicGitHubReader(kernel.publicWeb, () => kernel.clock.nowMs()),
      () => kernel.clock.nowMs(),
      new GitHubPinLedger(),
    ),
  );
}
