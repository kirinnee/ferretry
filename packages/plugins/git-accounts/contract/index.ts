/**
 * `@ferretry/plugin-git-accounts/contract`: Git accounts a person connects to this machine. GitHub by device flow, the
 * token sealed in this plugin's own document, never returned by any route, command or port.
 */
import type { Word } from '@ferretry/kernel/contract';

export * from './config.ts';
export * from './copy.ts';
export * from './endpoints.ts';
export * from './backup.ts';
export * from './files.ts';
export * from './gh.ts';
export * from './gh-acts.ts';
export * from './gh-ask.ts';
export * from './gh-page.ts';
export * from './gh-program.ts';
export * from './gh-settings.ts';
export * from './known-hosts.ts';
export * from './merge.ts';
export * from './policy.ts';
export * from './project-keys.ts';
export * from './placement.ts';
export * from './repositories.ts';
export * from './token.ts';
export * from './retirers.ts';
export * from './port.ts';
export * from './wire.ts';

export const GIT_ACCOUNTS_WORDS: readonly Word[] = [
  { word: 'Git account', means: 'a GitHub login connected to this machine, so ferrets can push and sign as it' },
];
