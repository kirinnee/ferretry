/**
 * The rules a ferret's `gh` run is judged by, read from the config file in effect AT THE MOMENT OF THE CALL (never cached at boot,
 * never taken from a request): a person's change to Off while a run waits is seen by the check right before the send.
 */
import type { ConfigPort } from '@ferretry/kernel/contract';
import { type GhRules, ghRulesOf, GitAccountsConfigFile, settingOf } from '../../contract/index.ts';

export const ghRulesFrom = (config: Pick<ConfigPort, 'file' | 'fileState'>): GhRules => {
  const { state, inEffect } = config.fileState(GitAccountsConfigFile);
  return ghRulesOf(config.file(GitAccountsConfigFile)?.acts, { state, inEffect });
};

/** What the person chose for ferrets READING repositories (the row `read`), from the file in effect right now: lent to Pulls for the watches that start without a yes. */
export const ghLookFrom =
  (config: Pick<ConfigPort, 'file' | 'fileState'>): (() => 'on' | 'ask' | 'off') =>
  () =>
    settingOf('read', ghRulesFrom(config).rows);
