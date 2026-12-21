import { describe, it } from 'bun:test';
import should from 'should';
import {
  REGISTRY_INSTALLS_SCHEMA_VERSION,
  RegistryInstalledFileSchema,
  RegistryInstallRecordSchema,
  RegistryInstallStateError,
  RegistryInstallStateSchema,
  EMPTY_REGISTRY_INSTALL_STATE,
} from '../../../daemon/lib/registry-installs/store.ts';

/**
 * What the machine remembers about installs: the shapes the file may hold, and what an empty one is.
 * A damaged file is refused by the parse, never answered as "no installs" (the adapter turns the throw
 * into {@link RegistryInstallStateError}).
 */

const SHA = 'a'.repeat(64);
const DAEMON = `fy_daemon_${'A'.repeat(43)}`;
const INSTALL = `cin_${'i'.repeat(22)}`;

const record = {
  installId: INSTALL,
  installedAt: '2026-10-31T09:00:00.000Z',
  provenance: {
    source: 'registry',
    publisher: DAEMON,
    publisherName: 'kirin-box',
    registryId: `cat_${'c'.repeat(22)}`,
    registryName: "Kirin's registry",
    itemId: `itm_${'s'.repeat(22)}`,
    kind: 'skill',
    name: 'pdf-tools',
    version: 1,
    digest: `sha256:${SHA}`,
  },
  target: { scope: 'project', projectRoot: '/srv/app', harness: 'claude' },
  destination: '/srv/app/.claude/skills/pdf-tools',
  key: 'project:/srv/app:claude:skill:pdf-tools',
  files: [{ path: 'SKILL.md', sha256: SHA }],
  secretBindings: {},
};

describe('the file of installs', () => {
  it('starts empty, at the current schema version', () => {
    should(EMPTY_REGISTRY_INSTALL_STATE).deepEqual({
      schemaVersion: REGISTRY_INSTALLS_SCHEMA_VERSION,
      installs: [],
      publishers: {},
      pins: {},
      revisions: {},
    });
    should(() => RegistryInstallStateSchema.parse(EMPTY_REGISTRY_INSTALL_STATE)).not.throw();
  });

  it('reads a record with a whole-file entry and one that names a server inside a shared file', () => {
    should(RegistryInstalledFileSchema.safeParse({ path: '.mcp.json', sha256: SHA, entry: 'acme' }).success).be.true();
    should(RegistryInstallRecordSchema.safeParse(record).success).be.true();
  });

  it('reads a stored record without a source tag as the original registry case', () => {
    const { source: _source, ...provenance } = record.provenance;
    should(RegistryInstallRecordSchema.parse({ ...record, provenance }).provenance).deepEqual(record.provenance);
  });

  it('reads a full state with a publisher, a pin and a revision', () => {
    const state = {
      schemaVersion: 1,
      installs: [record],
      publishers: { [DAEMON]: '2026-10-31T09:00:00.000Z' },
      pins: { [record.provenance.registryId]: DAEMON },
      revisions: { [record.provenance.registryId]: 3 },
    };

    should(RegistryInstallStateSchema.parse(state)).deepEqual(state);
  });

  it('refuses a hash that is not 64 lowercase hex characters', () => {
    for (const sha256 of ['A'.repeat(64), 'a'.repeat(63), 'zz'.repeat(32)])
      should(RegistryInstalledFileSchema.safeParse({ path: 'SKILL.md', sha256 }).success).be.false();
  });

  it('refuses an empty path, an empty entry, and a field it does not know', () => {
    should(RegistryInstalledFileSchema.safeParse({ path: '', sha256: SHA }).success).be.false();
    should(RegistryInstalledFileSchema.safeParse({ path: 'x', sha256: SHA, entry: '' }).success).be.false();
    should(RegistryInstalledFileSchema.safeParse({ path: 'x', sha256: SHA, extra: 1 }).success).be.false();
    should(RegistryInstallRecordSchema.safeParse({ ...record, extra: 1 }).success).be.false();
  });

  it('refuses a record with no key, or a bad install id', () => {
    should(RegistryInstallRecordSchema.safeParse({ ...record, key: '' }).success).be.false();
    should(RegistryInstallRecordSchema.safeParse({ ...record, installId: 'cin_short' }).success).be.false();
  });

  it('refuses another schema version, a missing section, and an unknown one', () => {
    should(
      RegistryInstallStateSchema.safeParse({ ...EMPTY_REGISTRY_INSTALL_STATE, schemaVersion: 2 }).success,
    ).be.false();
    const { pins: _pins, ...withoutPins } = EMPTY_REGISTRY_INSTALL_STATE;
    should(RegistryInstallStateSchema.safeParse(withoutPins).success).be.false();
    should(RegistryInstallStateSchema.safeParse({ ...EMPTY_REGISTRY_INSTALL_STATE, extra: 1 }).success).be.false();
  });

  it('refuses a pin to something that is not a daemon id, and a revision below one', () => {
    const registryId = record.provenance.registryId;
    should(
      RegistryInstallStateSchema.safeParse({ ...EMPTY_REGISTRY_INSTALL_STATE, pins: { [registryId]: 'nobody' } })
        .success,
    ).be.false();
    should(
      RegistryInstallStateSchema.safeParse({ ...EMPTY_REGISTRY_INSTALL_STATE, revisions: { [registryId]: 0 } }).success,
    ).be.false();
  });

  it('names its error so a caller can tell a damaged file from a bug', () => {
    const error = new RegistryInstallStateError('damaged');

    should(error).be.instanceOf(Error);
    should(error.name).equal('RegistryInstallStateError');
    should(error.message).equal('damaged');
  });
});
