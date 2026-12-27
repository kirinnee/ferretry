/**
 * The rules a ferret's `gh` run is judged by, read from the config file in effect AT THE MOMENT OF THE CALL (never cached at boot,
 * never taken from a request): a person's change to Off while a run waits is seen by the check right before the send.
 */
import type { ConfigPort } from '@ferretry/kernel/contract';
import { type GhRules, ghRulesOf, GitAccountsConfigFile } from '../../contract/index.ts';

export const ghRulesFrom = (config: Pick<ConfigPort, 'file' | 'fileState'>): GhRules => {
  const { state, inEffect } = config.fileState(GitAccountsConfigFile);
  return ghRulesOf(config.file(GitAccountsConfigFile)?.acts, { state, inEffect });
};
