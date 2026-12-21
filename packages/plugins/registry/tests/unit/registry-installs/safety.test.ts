import { beforeAll, expect, test } from 'bun:test';
import type { RegistryProvenance } from '../../../daemon/lib/boundary.ts';
import { safetySignals, knownFromRecord } from '../../../daemon/lib/registry-installs/safety.ts';
import { RegistryPublicIntake } from '../../../daemon/lib/registry-installs/public-intake.ts';
import type { RegistryInstallRecord } from '../../../daemon/lib/registry-installs/store.ts';
import type { RegistryPublicReader } from '../../../daemon/lib/registry-installs/public-read.ts';
import { RegistryInstallRefusalError } from '../../../daemon/lib/registry-installs/ports.ts';
import type { DaemonIdentity } from '../../../daemon/lib/relay-wire/index.ts';
import { crypto, newIdentity, skillItem } from '../../support/registry-fixtures.ts';
import { GOVERNANCE, projectTarget, request, rig } from './service-support.ts';

const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const DAY = 86_400_000;
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const digest = `sha256:${'a'.repeat(64)}`;

const signed = (name: string, publisher = 'fy_daemon_alice'): RegistryProvenance =>
  ({
    source: 'registry',
    publisher,
    publisherName: 'alice',
    registryId: 'cat_x',
    registryName: 'R',
    itemId: 'itm_x',
    kind: 'mcp',
    name,
    version: 1,
    digest,
  }) as unknown as RegistryProvenance;

const publicOrigin = (key: string): RegistryProvenance => ({
  source: 'public',
  url: 'https://registry.example/entry',
  namespace: key,
  revision: '1.0.0',
  signedByPerson: false,
  sourceKey: 'k',
  kind: 'mcp',
  name: `mcp-${key.split('/')[1]}-0123456789abcdef`,
  digest,
  find: { list: 'mcp-registry', name: 'List', key },
});

const record = (provenance: RegistryProvenance): RegistryInstallRecord =>
  ({ installId: 'cin_x', provenance }) as unknown as RegistryInstallRecord;

test('an item with no known date has no age line, no wait and no brand-new flag', () => {
  const signals = safetySignals({
    provenance: publicOrigin('io.x/weather'),
    itemKind: 'mcp',
    installed: [],
    publishedAt: undefined,
    now: NOW,
  });
  expect(signals).toEqual({ warnings: [] });
});

test('a public item under 3 days old waits and is flagged brand new; an old one neither', () => {
  const young = safetySignals({
    provenance: publicOrigin('io.x/weather'),
    itemKind: 'mcp',
    installed: [],
    publishedAt: ago(DAY),
    now: NOW,
  });
  expect(young.publishedAt).toBe(ago(DAY));
  expect(young.waitsUntil).toBe(new Date(NOW + 2 * DAY).toISOString());
  expect(young.warnings.map(warning => warning.code)).toEqual(['brand-new']);
  expect(young.warnings[0]?.text).toContain('Published 1 day ago');
  const old = safetySignals({
    provenance: publicOrigin('io.x/weather'),
    itemKind: 'mcp',
    installed: [],
    publishedAt: ago(5 * DAY),
    now: NOW,
  });
  expect(old).toEqual({ publishedAt: ago(5 * DAY), warnings: [] });
});

test('a signed item under 3 days old is flagged brand new but never waits', () => {
  const signals = safetySignals({
    provenance: signed('weather'),
    itemKind: 'mcp',
    installed: [],
    publishedAt: ago(DAY),
    now: NOW,
  });
  expect(signals.waitsUntil).toBeUndefined();
  expect(signals.warnings[0]?.text).not.toContain('wait');
});

test('a name close to an installed one of the same kind is flagged; the same item updating is not', () => {
  const installed = [record(signed('linear-tracker')), record(signed('release-notes', 'fy_daemon_alice'))];
  const other = safetySignals({
    provenance: signed('linear-trackr', 'fy_daemon_mallory'),
    itemKind: 'mcp',
    installed,
    publishedAt: undefined,
    now: NOW,
  });
  expect(other.warnings).toEqual([
    { code: 'looks-like-another', text: 'Looks like linear-tracker, which you already have.' },
  ]);
  const update = safetySignals({
    provenance: signed('linear-tracker'),
    itemKind: 'mcp',
    installed,
    publishedAt: undefined,
    now: NOW,
  });
  expect(update.warnings).toEqual([]);
});

test('a public list entry is known by the end of its key, not by its hashed install name', () => {
  expect(knownFromRecord(record(publicOrigin('io.github.acme/weather-mcp')))).toEqual({
    kind: 'mcp',
    name: 'weather-mcp',
    origin: 'public:io.github.acme',
  });
  const found = safetySignals({
    provenance: publicOrigin('io.github.evil/weather-mpc'),
    itemKind: 'mcp',
    installed: [record(publicOrigin('io.github.acme/weather-mcp'))],
    publishedAt: undefined,
    now: NOW,
  });
  expect(found.warnings.map(warning => warning.text)).toEqual(['Looks like weather-mcp, which you already have.']);
});

test('a near miss of a well-known name is flagged, and at most three flags are shown', () => {
  const found = safetySignals({
    provenance: signed('g1thub'),
    itemKind: 'mcp',
    installed: [],
    publishedAt: undefined,
    now: NOW,
  });
  expect(found.warnings).toEqual([{ code: 'looks-like-another', text: 'Looks like github, a well-known name.' }]);
  const crowd = ['gitub1', 'gitub2', 'gitub3', 'gitub4', 'gitub5'].map(name => record(signed(name)));
  const many = safetySignals({
    provenance: signed('gitub'),
    itemKind: 'mcp',
    installed: crowd,
    publishedAt: undefined,
    now: NOW,
  });
  expect(many.warnings).toHaveLength(3);
});

// ── through the service ────────────────────────────────────────────────────────────────────────────

let alice: DaemonIdentity;
beforeAll(async () => {
  alice = await newIdentity();
});

/** A public reader that reads one skill by https like the real one, then says it was published at `publishedAt`. */
const dated = (publishedAt: string | undefined): RegistryPublicReader => {
  const intake = new RegistryPublicIntake({
    crypto,
    web: {
      get: async url => ({
        url,
        status: 200,
        headers: { 'content-type': 'text/plain' },
        body: new TextEncoder().encode('# Notes\nSummarise the diff.'),
      }),
    },
    list: () => undefined,
    github: {
      resolve: async () => {
        throw new Error('not used');
      },
      read: async () => {
        throw new Error('not used');
      },
    },
  });
  return {
    read: async locator => {
      const read = await intake.read(locator);
      return read.kind === 'public' && publishedAt !== undefined ? { ...read, publishedAt } : read;
    },
  };
};
const locator = { type: 'https' as const, url: 'https://example.org/notes/SKILL.md', name: 'notes' };

const refused = async (work: Promise<unknown>): Promise<RegistryInstallRefusalError> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof RegistryInstallRefusalError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

test('a public item under 3 days old is refused at apply until the person says install now anyway', async () => {
  const r = rig({ publicReader: dated(new Date(Date.parse('2026-10-31T10:00:00.000Z') - DAY).toISOString()) });
  const preview = await r.service.previewPublic('project', { public: locator, target: projectTarget() });
  expect(preview.publishedAt).toBe('2026-10-30T10:00:00.000Z');
  expect(preview.waitsUntil).toBe('2026-11-02T10:00:00.000Z');
  expect(preview.warnings.map(warning => warning.code)).toContain('brand-new');
  const error = await refused(
    r.service.apply('project', { previewId: preview.previewId, secretBindings: {} }, GOVERNANCE),
  );
  expect(error.code).toBe('registry_waiting');
  expect(r.store.state.installs).toHaveLength(0);
  // the same review is still held: the same confirm, now with the choice
  const installed = await r.service.apply(
    'project',
    { previewId: preview.previewId, secretBindings: {}, installBeforeWait: true },
    GOVERNANCE,
  );
  expect(installed.install.provenance.source).toBe('public');
});

test('a wait that has ended needs no extra yes', async () => {
  // 5 minutes short of 3 days old, then the review is open for 6 minutes (a preview lives 10).
  const r = rig({ publicReader: dated('2026-10-28T10:05:00.000Z') });
  const preview = await r.service.previewPublic('project', { public: locator, target: projectTarget() });
  expect(preview.waitsUntil).toBe('2026-10-31T10:05:00.000Z');
  r.clock.now += 6 * 60_000;
  const installed = await r.service.apply('project', { previewId: preview.previewId, secretBindings: {} }, GOVERNANCE);
  expect(installed.install.installId).toBeDefined();
});

test('a public item over 3 days old, or with no date, does not wait', async () => {
  for (const publishedAt of ['2026-10-20T10:00:00.000Z', undefined]) {
    const r = rig({ publicReader: dated(publishedAt) });
    const preview = await r.service.previewPublic('project', { public: locator, target: projectTarget() });
    expect(preview.waitsUntil).toBeUndefined();
    await r.service.apply('project', { previewId: preview.previewId, secretBindings: {} }, GOVERNANCE);
  }
});

test('a signed registry item shows its age and never waits, even when new', async () => {
  const r = rig();
  const preview = await r.service.preview('project', await request(alice, skillItem(alice.daemonId), projectTarget()));
  expect(preview.publishedAt).toBe('2026-10-31T09:00:00.000Z');
  expect(preview.waitsUntil).toBeUndefined();
  expect(preview.warnings.map(warning => warning.code)).toContain('brand-new');
  await r.service.apply('project', { previewId: preview.previewId, secretBindings: {} }, GOVERNANCE);
});

test('an install that is a near miss of one already here is flagged at review', async () => {
  const r = rig();
  const first = await r.service.preview(
    'project',
    await request(alice, skillItem(alice.daemonId, { name: 'release-notes' }), projectTarget()),
  );
  await r.service.apply('project', { previewId: first.previewId, secretBindings: {} }, GOVERNANCE);
  const second = await r.service.preview(
    'project',
    await request(
      alice,
      skillItem(alice.daemonId, { itemId: `itm_${'z'.repeat(22)}`, name: 'release-note' }),
      projectTarget(),
    ),
  );
  expect(second.warnings.filter(warning => warning.code === 'looks-like-another')).toEqual([
    { code: 'looks-like-another', text: 'Looks like release-notes, which you already have.' },
  ]);
});
