/** The ferrets' Git settings over the real ports: one decision (`parts.ts`) for a start and, whenever something it follows changes, for every ferret that runs. */
import type { FerretChangedPayload, LaunchPartSource } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, Log } from '@ferretry/kernel/contract';
import type { RunFolder } from '@ferretry/plugin-accounts/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccount } from '../../../contract/index.ts';
import type { ConversationNoticeApi } from '../../../contract/others.ts';
import { personGit } from '../../adapters/push-rules.ts';
import type { TrustedLaunch } from '../../lib/program-locator.ts';
import type { GhShimFolders } from '../gh-shim/shim.ts';
import { FerretSettings, type SettingsFolder } from './ferret-settings.ts';
import { type AccountLaunchDeps, accountLaunchParts } from './parts.ts';
import { gitSettingsRenewal } from './renewal.ts';
import { signingPrograms } from './signing-programs.ts';

export interface LaunchWiringDeps
  extends Pick<AccountLaunchDeps, 'commonDirectory' | 'home' | 'projects' | 'closedPushes'> {
  readonly kernel: {
    readonly spawn: Pick<KernelPorts['spawn'], 'run'>;
    readonly paths: Pick<KernelPorts['paths'], 'home'>;
    readonly log: Pick<Log, 'warn'>;
  };
  readonly git: () => Promise<TrustedLaunch>;
  readonly shims: () => Promise<GhShimFolders | undefined>;
  readonly folder: SettingsFolder;
  readonly workFolder: (ferret: string) => Promise<string | undefined>;
}

/** Who holds the accounts and their keys. */
export interface LaunchKeys {
  readonly accounts: { list(): Promise<readonly GitAccount[]> };
  readonly project: { launchKit: AccountLaunchDeps['kit'] };
  readonly gpg: { launchKit: NonNullable<AccountLaunchDeps['gpg']> };
  readonly signing: { socketFor: NonNullable<AccountLaunchDeps['signingAgent']> };
  readonly runFolder: Pick<RunFolder, 'path' | 'publish'>;
}

/** The plugins that may be off: `undefined` is not "there are none". */
export interface LaunchNeighbours {
  projects(): { list(): Promise<readonly ProjectInfo[]> } | undefined;
  ferrets(): { list(filter: { readonly live: true }): Promise<readonly { readonly id: string }[]> } | undefined;
  conversation(): ConversationNoticeApi | undefined;
}

export interface LaunchWiring {
  readonly parts: LaunchPartSource;
  /** After any change of a project, a link, an account or a key. Never throws. */
  readonly renew: () => Promise<void>;
  readonly changed: (payload: Pick<FerretChangedPayload, 'ferret' | 'change'>) => void;
}

export function launchWiring(
  { kernel, git, shims, folder, workFolder, ...rest }: LaunchWiringDeps,
  keys: LaunchKeys,
  neighbours: LaunchNeighbours,
): LaunchWiring {
  const settings = new FerretSettings({
    folder,
    tools: async () => {
      const ready = await shims();
      return ready === undefined
        ? undefined
        : { sshHelper: `${ready.shims}/git-ssh`, refuseToSign: `${ready.shims}/git-refuse-to-sign` };
    },
    person: personGit(kernel.spawn, git, () => kernel.paths.home()),
    log: kernel.log,
  });
  const deps: AccountLaunchDeps = {
    ...rest,
    accounts: () => keys.accounts.list(),
    kit: (account, project) => keys.project.launchKit(account, project),
    gpg: account => keys.gpg.launchKit(account),
    signingAgent: (account, project, real) => keys.signing.socketFor(account, project, real),
    signingProgram: signingPrograms(keys.runFolder),
    sshHelper: async () => {
      const ready = await shims();
      return ready === undefined ? undefined : `${ready.shims}/git-ssh`;
    },
  };
  return {
    parts: accountLaunchParts({ ...deps, settings }),
    renew: gitSettingsRenewal({
      ...deps,
      projects: async () => await neighbours.projects()?.list(),
      settings,
      ferrets: async () => ((await neighbours.ferrets()?.list({ live: true })) ?? []).map(each => each.id),
      workFolder,
      tell: async (ferret, message) => {
        const sent = await neighbours
          .conversation()
          ?.send(ferret, { kind: 'git-accounts' }, { message, label: 'fyi' })
          .catch(() => undefined);
        if (sent?.ok !== true) kernel.log.warn('git-accounts: a ferret could not be told that its Git account is gone');
      },
      log: kernel.log,
    }),
    changed: ({ ferret, change }) => {
      if (change === 'removed') void settings.removed(ferret);
    },
  };
}
