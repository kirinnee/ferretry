/**
 * `@ferretry/plugin-pulls/contract`: pull requests and CI for a project's repositories. The wire shapes every E unit
 * reads, the policy entries and the cache's state file. No shape carries a token.
 */
import type { Word } from '@ferretry/kernel/contract';

export * from './branches.ts';
export * from './ci-read.ts';
export * from './issues.ts';
export * from './releases.ts';
export * from './page.ts';
export * from './post.ts';
export * from './review.ts';
export * from './ferret-pull.ts';
export * from './content.ts';
export * from './files.ts';
export * from './poke.ts';
export * from './job-log.ts';
export * from './merge.ts';
export * from './merge-card.ts';
export * from './repo-facts.ts';
export * from './app-hooks.ts';
export * from './ferret-project.ts';
export * from './link-names.ts';
export * from './ferret-repo-status.ts';
export * from './repo-segment.ts';
export * from './rerun.ts';
export * from './policy.ts';
export * from './refused.ts';
export * from './state-def.ts';
export * from './watch.ts';
export * from './wire.ts';

export const PULLS_WORDS: readonly Word[] = [
  { word: 'PR', means: 'a pull request on a connected GitHub repository' },
  { word: 'CI', means: 'the checks and workflow runs GitHub shows for a commit' },
];
export * from './webhook.ts';
export * from './endpoints.ts';
