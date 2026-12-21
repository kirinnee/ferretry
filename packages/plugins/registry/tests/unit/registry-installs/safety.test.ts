import { beforeAll, expect, test } from 'bun:test';
import type { RegistryProvenance } from '../../../daemon/lib/boundary.ts';
import { safetySignals, knownFromRecord, machineInventory } from '../../../daemon/lib/registry-installs/safety.ts';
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

const directOrigin = (): RegistryProvenance => {
  const { find: _find, ...rest } = publicOrigin('acme/notes') as Extract<RegistryProvenance, { source: 'public' }>;
  return { ...rest, kind: 'skill', name: 'notes' };
};

test('a public list or site item with no trusted date is new: it waits and says its age is unknown', () => {
  const signals = safetySignals({
    provenance: publicOrigin('io.x/weather'),
    itemKind: 'mcp',
    installed: [],
    publishedAt: undefined,
    now: NOW,
  });
  expect(signals.publishedAt).toBeUndefined();
  expect(signals.waitsUntil).toBe(new Date(NOW + 3 * DAY).toISOString());
  expect(signals.warnings).toEqual([
    {
      code: 'brand-new',
      text: 'Age unknown. This source does not say when it was published, so it is treated as new. Public items wait 3 days unless you choose Download now.',
    },
  ]);
});

test('a direct one-item address with no date stays outside the wait', () => {
  const signals = safetySignals({
    provenance: directOrigin(),
    itemKind: 'skill',
    installed: [],
    publishedAt: undefined,
    now: NOW,
  });
  expect(signals).toEqual({ warnings: [] });
});

test('a signed export through the public door waits whatever its signer says; its dates are not trusted', () => {
  const signals = safetySignals({
    provenance: signed('weather'),
    itemKind: 'mcp',
    installed: [],
    publishedAt: ago(30 * DAY),
    publicDoor: true,
    now: NOW,
  });
  expect(signals.publishedAt).toBeUndefined();
  expect(signals.waitsUntil).toBe(new Date(NOW + 3 * DAY).toISOString());
  expect(signals.warnings.map(warning => warning.code)).toEqual(['brand-new']);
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
    origin: 'public:list:mcp-registry:io.github.acme',
  });
  const found = safetySignals({
    provenance: publicOrigin('io.github.evil/weather-mpc'),
    itemKind: 'mcp',
    installed: [record(publicOrigin('io.github.acme/weather-mcp'))],
    publishedAt: ago(10 * DAY),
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

test('a name close to anything on this machine is flagged, whichever way it got there', () => {
  const found = safetySignals({
    provenance: signed('linear-trackr'),
    itemKind: 'mcp',
    installed: [],
    inventory: [
      { kind: 'mcp', name: 'linear-tracker' },
      { kind: 'skill', name: 'linear-trackr2' },
    ],
    publishedAt: undefined,
    now: NOW,
  });
  expect(found.warnings.map(warning => warning.text)).toEqual(['Looks like linear-tracker, which you already have.']);
});

test('a direct address that is not a URL still has an origin, and the machine inventory feeds the service review', async () => {
  const odd = { ...directOrigin(), url: 'not a url' } as RegistryProvenance;
  expect(knownFromRecord(record(odd)).origin).toBe('public:host:unknown:acme');
  const r = rig({ inventory: async () => [{ kind: 'skill', name: 'noets' }] });
  const preview = await r.service.preview(
    'project',
    await request(alice, skillItem(alice.daemonId, { name: 'notes' }), projectTarget()),
  );
  expect(preview.warnings.filter(warning => warning.code === 'looks-like-another')).toEqual([
    { code: 'looks-like-another', text: 'Looks like noets, which you already have.' },
  ]);
  const broken = rig({
    inventory: async () => {
      throw new Error('Skills is off');
    },
  });
  const quiet = await broken.service.preview(
    'project',
    await request(alice, skillItem(alice.daemonId, { name: 'notes' }), projectTarget()),
  );
  expect(quiet.warnings.filter(warning => warning.code === 'looks-like-another')).toEqual([]);
});

test('an installed item is not flagged against its own copy in the machine inventory', () => {
  const own = record(publicOrigin('io.github.acme/weather-mcp'));
  const found = safetySignals({
    provenance: publicOrigin('io.github.acme/weather-mcp'),
    itemKind: 'mcp',
    installed: [own],
    inventory: [{ kind: 'mcp', name: own.provenance.name }],
    publishedAt: ago(10 * DAY),
    now: NOW,
  });
  expect(found.warnings).toEqual([]);
});

test('the official registry and a custom site are two publishers even for the same namespace and name', () => {
  const official = publicOrigin('io.github.acme/weather');
  const custom = { ...official, find: { list: 'site-abc', name: 'A site', key: 'io.github.acme/weather' } };
  expect(knownFromRecord(record(official)).origin).not.toBe(knownFromRecord(record(custom)).origin);
  const found = safetySignals({
    provenance: custom,
    itemKind: 'mcp',
    installed: [record(official)],
    publishedAt: ago(10 * DAY),
    now: NOW,
  });
  expect(found.warnings).toEqual([
    {
      code: 'looks-like-another',
      text: 'Another publisher’s weather is already installed here. This one has the same name.',
    },
  ]);
});

test('an item of the same list and owner is an update, not another publisher', () => {
  const official = publicOrigin('io.github.acme/weather');
  const found = safetySignals({
    provenance: official,
    itemKind: 'mcp',
    installed: [record(official)],
    publishedAt: ago(10 * DAY),
    now: NOW,
  });
  expect(found.warnings).toEqual([]);
});

// ── through the service ────────────────────────────────────────────────────────────────────────────

let alice: DaemonIdentity;
beforeAll(async () => {
  alice = await newIdentity();
});

/** A public reader that reads one skill by https like the real one, then says it was published at `publishedAt`. */
const dated = (
  publishedAt: string | undefined,
  direct = false,
  body = '# Notes\nSummarise the diff.',
): RegistryPublicReader => {
  const intake = new RegistryPublicIntake({
    crypto,
    web: {
      get: async url => ({
        url,
        status: 200,
        headers: { 'content-type': 'text/plain' },
        body: new TextEncoder().encode(body),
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
      if (read.kind !== 'public') return read;
      // Found through a list or site, as the official registry's own entry would be, unless it is a direct address.
      const listed = direct
        ? read
        : {
            ...read,
            provenance: { ...read.provenance, find: { list: 'mcp-registry', name: 'List', key: 'acme/notes' } },
          };
      return publishedAt === undefined ? listed : { ...listed, publishedAt };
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

test('a public item under 3 days old is refused at apply until the person chooses Download now', async () => {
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

test('a public list item with no trusted date waits like a new one, and Download now gets past it', async () => {
  const r = rig({ publicReader: dated(undefined) });
  const preview = await r.service.previewPublic('project', { public: locator, target: projectTarget() });
  expect(preview.publishedAt).toBeUndefined();
  expect(preview.waitsUntil).toBe('2026-11-03T10:00:00.000Z');
  const error = await refused(
    r.service.apply('project', { previewId: preview.previewId, secretBindings: {} }, GOVERNANCE),
  );
  expect(error.code).toBe('registry_waiting');
  await r.service.apply(
    'project',
    { previewId: preview.previewId, secretBindings: {}, installBeforeWait: true },
    GOVERNANCE,
  );
});

test('a signed export reached through the public door keeps the public wait', async () => {
  const signedRead = async () => await request(alice, skillItem(alice.daemonId), projectTarget());
  const reader: RegistryPublicReader = {
    read: async () => {
      const { target: _target, ...signedRequest } = await signedRead();
      return { kind: 'registry', signed: signedRequest, fetchedFrom: 'https://example.org/export.json' };
    },
  };
  const r = rig({ publicReader: reader });
  const preview = await r.service.previewPublic('project', { public: locator, target: projectTarget() });
  expect(preview.publishedAt).toBeUndefined();
  expect(preview.waitsUntil).toBe('2026-11-03T10:00:00.000Z');
  const error = await refused(
    r.service.apply('project', { previewId: preview.previewId, secretBindings: {} }, GOVERNANCE),
  );
  expect(error.code).toBe('registry_waiting');
});

test('a public item over 3 days old, or a direct address with no date, does not wait', async () => {
  for (const [publishedAt, direct] of [
    ['2026-10-20T10:00:00.000Z', false],
    [undefined, true],
  ] as const) {
    const r = rig({ publicReader: dated(publishedAt, direct) });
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

test('the machine inventory is every skill and MCP server it declares, by kind and name, and survives a kind that is off', async () => {
  const skills = { list: async () => [{ path: '/a/SKILL.md', name: 'notes' }] };
  const mcp = { servers: async () => [{ name: 'weather' }, { name: 'weather' }] as never };
  expect(await machineInventory(skills, mcp)).toEqual([
    { kind: 'skill', name: 'notes' },
    { kind: 'mcp', name: 'weather' },
  ]);
  const off = {
    list: async () => {
      throw new Error('Skills is not available');
    },
  };
  expect(await machineInventory(off, mcp)).toEqual([{ kind: 'mcp', name: 'weather' }]);
});

const preview = (r: ReturnType<typeof rig>) =>
  r.service.previewPublic('project', { public: locator, target: projectTarget() });

test('an undated public item previewed again after its 3 days opens normally; the age stays unknown', async () => {
  const r = rig({ publicReader: dated(undefined) });
  const first = await preview(r);
  expect(first.waitsUntil).toBe('2026-11-03T10:00:00.000Z');
  // 2 days later it is the same wait, counted from the first look (not restarted)
  r.clock.now += 2 * DAY;
  const second = await preview(r);
  expect(second.waitsUntil).toBe('2026-11-03T10:00:00.000Z');
  // past 3 days from the FIRST look: no wait, still "age unknown" (no publication date invented)
  r.clock.now += DAY + 60_000;
  const third = await preview(r);
  expect(third.waitsUntil).toBeUndefined();
  expect(third.publishedAt).toBeUndefined();
  expect(third.warnings.map(warning => warning.code)).not.toContain('brand-new');
  const installed = await r.service.apply('project', { previewId: third.previewId, secretBindings: {} }, GOVERNANCE);
  expect(installed.install.installId).toBeDefined();
});

test('a new digest or a new version of an undated public item starts its own wait', async () => {
  const r = rig({ publicReader: dated(undefined) });
  await preview(r);
  r.clock.now += 4 * DAY;
  expect((await preview(r)).waitsUntil).toBeUndefined();
  const changed = rig({ publicReader: dated(undefined, false, '# Notes\nSummarise the diff, then push it.') });
  changed.firstSeen.state = r.firstSeen.state;
  changed.clock.now = r.clock.now;
  const fresh = await changed.service.previewPublic('project', { public: locator, target: projectTarget() });
  expect(fresh.waitsUntil).toBe(new Date(r.clock.now + 3 * DAY).toISOString());
});

test('a public signed export keeps its first look too: a new version waits, the same one does not after 3 days', async () => {
  const exported = (itemVersion: number): RegistryPublicReader => ({
    read: async () => {
      const { target: _target, ...signedRequest } = await request(
        alice,
        skillItem(alice.daemonId, { itemVersion }),
        projectTarget(),
      );
      return { kind: 'registry', signed: signedRequest, fetchedFrom: 'https://example.org/export.json' };
    },
  });
  const r = rig({ publicReader: exported(1) });
  const first = await preview(r);
  expect(first.waitsUntil).toBe('2026-11-03T10:00:00.000Z');
  r.clock.now += 3 * DAY + 60_000;
  expect((await preview(r)).waitsUntil).toBeUndefined();
  const v2 = rig({ publicReader: exported(2) });
  v2.firstSeen.state = r.firstSeen.state;
  v2.clock.now = r.clock.now;
  const next = await v2.service.previewPublic('project', { public: locator, target: projectTarget() });
  expect(next.waitsUntil).toBe(new Date(r.clock.now + 3 * DAY).toISOString());
});

test('an unreadable first-seen file never blocks a review: the item just waits the full time', async () => {
  const r = rig({ publicReader: dated(undefined) });
  r.firstSeen.read = async () => {
    throw new Error('damaged');
  };
  expect((await preview(r)).waitsUntil).toBe('2026-11-03T10:00:00.000Z');
});

test('an MCP setup receipt never hides a skill of the same name from the comparison', () => {
  const mcpReceipt = record(signed('linear-tracker'));
  const found = safetySignals({
    provenance: { ...signed('linear-trackr', 'fy_daemon_mallory'), kind: 'skill' } as RegistryProvenance,
    itemKind: 'skill',
    installed: [mcpReceipt],
    inventory: [{ kind: 'skill', name: 'linear-tracker' }],
    publishedAt: undefined,
    now: NOW,
  });
  expect(found.warnings).toEqual([
    { code: 'looks-like-another', text: 'Looks like linear-tracker, which you already have.' },
  ]);
});
