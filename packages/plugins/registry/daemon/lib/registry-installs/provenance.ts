/** Origin identity and version policy, independent of files and runtime writes. */
import type { RegistryInstallTarget, RegistryProvenance, RegistryInstallWarning } from '../boundary.ts';
import type { RegistryInstallRecord, RegistryInstallState } from './store.ts';
import { RegistryInstallRefusalError } from './ports.ts';

/** A signer being familiar never implies a registry pin for a download. */
export const previewPublisher = (origin: RegistryProvenance, firstSeen: boolean) =>
  origin.source === 'public' ? undefined : { daemonId: origin.publisher, name: origin.publisherName, firstSeen };

const sameTarget = (left: RegistryInstallTarget, right: RegistryInstallTarget): boolean =>
  left.scope === 'machine'
    ? right.scope === 'machine'
    : left.scope === 'project'
      ? right.scope === 'project' && left.projectRoot === right.projectRoot && left.harness === right.harness
      : right.scope === 'runtime' && left.runtime === right.runtime && left.profile === right.profile;

const refuse = (code: RegistryInstallRefusalError['code'], message: string): never => {
  throw new RegistryInstallRefusalError(code, message);
};

export function judgeProvenance(
  state: RegistryInstallState,
  provenance: RegistryProvenance,
  revision: number,
  target: RegistryInstallTarget,
  allowOlder: boolean,
): {
  readonly replaces: RegistryInstallRecord | undefined;
  readonly warnings: readonly RegistryInstallWarning[];
  readonly firstSeen: boolean;
} {
  if (provenance.source === 'link') {
    const replaces = state.installs.find(
      install =>
        install.provenance.source === 'link' &&
        install.provenance.publisher === provenance.publisher &&
        install.provenance.itemId === provenance.itemId &&
        sameTarget(install.target, target),
    );
    if (
      replaces !== undefined &&
      (replaces.provenance.kind !== provenance.kind || replaces.provenance.name !== provenance.name)
    )
      refuse(
        'registry_install_conflict',
        'An installed copy cannot change its kind or installed name; remove the earlier install first.',
      );
    const older = replaces?.provenance.source === 'link' && provenance.version < replaces.provenance.version;
    if (older && !allowOlder)
      refuse(
        'registry_downgrade',
        'A newer version is installed here. Review this older copy before choosing to replace it.',
      );
    return {
      replaces,
      warnings: older
        ? [
            {
              code: 'older-version',
              text: `This is version ${provenance.version}; a newer version is installed here now.`,
            },
          ]
        : [],
      firstSeen: state.publishers[provenance.publisher] === undefined,
    };
  }
  if (provenance.source === 'public') {
    const replaces = state.installs.find(
      install =>
        install.provenance.source === 'public' &&
        install.provenance.sourceKey === provenance.sourceKey &&
        sameTarget(install.target, target),
    );
    if (
      replaces !== undefined &&
      (replaces.provenance.kind !== provenance.kind || replaces.provenance.name !== provenance.name)
    )
      refuse(
        'registry_install_conflict',
        'An installed public item cannot change its kind or installed name; remove the earlier install first.',
      );
    return { replaces, warnings: [], firstSeen: false };
  }
  const prior = state.installs.find(
    install => install.provenance.source === 'registry' && install.provenance.registryId === provenance.registryId,
  )?.provenance;
  const pinned = state.pins[provenance.registryId] ?? (prior?.source === 'registry' ? prior.publisher : undefined);
  if (pinned !== undefined && pinned !== provenance.publisher)
    refuse(
      'registry_publisher_changed',
      `${provenance.registryName} was installed from a different machine than the one that signed this file. A registry stays with the machine it first came from, so nothing was installed.`,
    );
  const seen = state.revisions[provenance.registryId];
  if (seen !== undefined && revision < seen)
    refuse(
      'registry_revision_older',
      `This is revision ${revision} of ${provenance.registryName}, and this machine has already installed from revision ${seen}. An older copy of a registry is not accepted.`,
    );
  const replaces = state.installs.find(
    install =>
      install.provenance.source === 'registry' &&
      install.provenance.publisher === provenance.publisher &&
      install.provenance.registryId === provenance.registryId &&
      install.provenance.itemId === provenance.itemId &&
      sameTarget(install.target, target),
  );
  if (replaces !== undefined && replaces.provenance.kind !== provenance.kind)
    refuse('registry_install_conflict', 'An installed item cannot change its kind. Remove the earlier install first.');
  const warnings: RegistryInstallWarning[] = [];
  if (replaces?.provenance.source === 'registry' && provenance.version < replaces.provenance.version) {
    if (!allowOlder)
      refuse(
        'registry_downgrade',
        `${provenance.name} version ${replaces.provenance.version} is installed here, and this file has version ${provenance.version}. Installing an older version has to be chosen.`,
      );
    warnings.push({
      code: 'older-version',
      text: `This is version ${provenance.version}; version ${replaces.provenance.version} is installed here now.`,
    });
  }
  const firstSeen = state.publishers[provenance.publisher] === undefined;
  if (firstSeen)
    warnings.push({
      code: 'first-publisher',
      text: `This is the first thing installed from ${provenance.publisherName}. From now on ${provenance.registryName} can only come from this same machine.`,
    });
  return { replaces, warnings, firstSeen };
}

/** Only a verified registry origin contributes publisher pins and the signed revision high-water mark. */
export function rememberOrigin(
  state: RegistryInstallState,
  provenance: RegistryProvenance,
  revision: number,
  installedAt: string,
) {
  if (provenance.source === 'link')
    return {
      publishers: {
        ...state.publishers,
        [provenance.publisher]: state.publishers[provenance.publisher] ?? installedAt,
      },
      pins: state.pins,
      revisions: state.revisions,
    };
  return provenance.source !== 'registry'
    ? { publishers: state.publishers, pins: state.pins, revisions: state.revisions }
    : {
        publishers: {
          ...state.publishers,
          [provenance.publisher]: state.publishers[provenance.publisher] ?? installedAt,
        },
        pins: { ...state.pins, [provenance.registryId]: state.pins[provenance.registryId] ?? provenance.publisher },
        revisions: {
          ...state.revisions,
          [provenance.registryId]: Math.max(state.revisions[provenance.registryId] ?? 0, revision),
        },
      };
}
