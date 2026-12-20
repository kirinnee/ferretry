import { expect, test } from 'bun:test';
import { RegistryOpenedLinks } from '../../../daemon/lib/registry-installs/opened-links.ts';
import {
  RegistryLinkOpenRequestSchema,
  SharedRegistryLinkBundleSchema,
  SharedRegistryItemSchema,
} from '../../../contract/wire/index.ts';
import { linkWorld, LINK_AT } from '../../support/worker/links.ts';
import { relayCrypto } from '../../support/worker/identities.ts';
import { registryItemDigest, signRegistryLink } from '../../../worker/src/lib/registry-signature.ts';
import { GOVERNANCE, projectTarget, rig } from './service-support.ts';

const caller = { id: 'device:one', mayListSecrets: false };
function held() {
  const clock = { now: Date.parse(LINK_AT) };
  let serial = 0;
  return {
    clock,
    service: new RegistryOpenedLinks({
      crypto: relayCrypto,
      now: () => clock.now,
      mint: () => `cip_${String(++serial).padStart(22, 'A')}`,
    }),
  };
}

test('held links are caller-bound, time-limited, idempotent on retry, and evicted only for the same caller', async () => {
  const w = await linkWorld();
  const r = held();
  const request = { publisher: w.link.publisher, bundle: w.bundle };
  const first = await r.service.open(request, 'one');
  r.clock.now += 1;
  expect(await r.service.open(request, 'one')).toEqual(first);
  expect(() => r.service.get(first.openedId, 'two')).toThrow('The review ended');
  const second = await r.service.open(request, 'two');
  for (let at = 0; at < 8; at++) {
    const fresh = await linkWorld({ linkId: `lnk_${String(at).padStart(22, 'B')}` });
    await r.service.open({ publisher: fresh.link.publisher, bundle: fresh.bundle }, 'one');
  }
  expect(() => r.service.get(first.openedId, 'one')).toThrow('The review ended');
  expect(r.service.get(second.openedId, 'two').view).toEqual(second);
  r.clock.now += 600_000;
  expect(() => r.service.get(second.openedId, 'two')).toThrow('The review ended');
  const renewed = await r.service.open(request, 'two');
  expect(renewed.openedId).not.toBe(second.openedId);
});

test('a changed signature, wrong pinned publisher, expired copy and stale sequence are refused without a hold', async () => {
  const w = await linkWorld();
  const r = held();
  const wrong = await linkWorld();
  await expect(r.service.open({ publisher: wrong.link.publisher, bundle: w.bundle }, 'one')).rejects.toThrow(
    'could not be verified',
  );
  const changed = structuredClone(w.bundle);
  changed.signedLink.link.publisherName = 'changed';
  await expect(r.service.open({ publisher: w.link.publisher, bundle: changed }, 'one')).rejects.toThrow(
    'could not be verified',
  );
  const highLink = { ...w.link, sequence: 2 };
  const signed = await signRegistryLink(relayCrypto, w.identity, highLink);
  if (!signed.ok) throw Error('test signing failed');
  await r.service.open({ publisher: w.link.publisher, bundle: { ...w.bundle, signedLink: signed.value } }, 'one');
  await expect(r.service.open({ publisher: w.link.publisher, bundle: w.bundle }, 'one')).rejects.toThrow('newer copy');
  r.clock.now = Date.parse(w.link.notAfter);
  await expect(r.service.open({ publisher: w.link.publisher, bundle: w.bundle }, 'one')).rejects.toThrow(
    'The review ended',
  );
  r.clock.now += 300_001;
  await expect(r.service.open({ publisher: w.link.publisher, bundle: w.bundle }, 'one')).rejects.toThrow(
    'The review ended',
  );
});

test('link copies use the existing preview/apply and cannot extend their open lifetime by changing targets', async () => {
  const w = await linkWorld();
  const r = rig();
  r.clock.now = Date.parse(LINK_AT);
  const opened = await r.inner.openLink({ publisher: w.link.publisher, bundle: w.bundle }, caller);
  expect(await r.inner.resumeLink(opened.openedId, caller)).toEqual(opened);
  await expect(
    r.inner.previewLink('project', { openedId: opened.openedId, target: projectTarget() }, { ...caller, id: 'other' }),
  ).rejects.toThrow('The review ended');
  r.clock.now += 300_000;
  const preview = await r.inner.previewLink('project', { openedId: opened.openedId, target: projectTarget() }, caller);
  expect(preview.expiresAt).toBe(opened.expiresAt);
  expect(preview.provenance).toMatchObject({ source: 'link', linkId: w.link.linkId });
  expect(preview.publisher?.firstSeen).toBe(true);
  expect(r.store.writes).toBe(0);
  const applied = await r.inner.apply(
    'project',
    { previewId: preview.previewId, secretBindings: {} },
    caller,
    GOVERNANCE,
  );
  expect(applied.install.provenance).toEqual(opened.provenance);
  expect(r.store.state.pins).toEqual({});
  expect(r.store.state.revisions).toEqual({});
  const next = await r.inner.previewLink('project', { openedId: opened.openedId, target: projectTarget() }, caller);
  expect(next.publisher?.firstSeen).toBe(false);
  const record = r.store.state.installs[0];
  if (record === undefined || record.provenance.source !== 'link') throw Error('missing link install');
  r.store.state = { ...r.store.state, installs: [{ ...record, provenance: { ...record.provenance, version: 99 } }] };
  await expect(
    r.inner.previewLink('project', { openedId: opened.openedId, target: projectTarget() }, caller),
  ).rejects.toMatchObject({ code: 'registry_downgrade' });
  const older = await r.inner.previewLink(
    'project',
    { openedId: opened.openedId, target: projectTarget(), allowOlder: true },
    caller,
  );
  expect(older.warnings).toContainEqual(expect.objectContaining({ code: 'older-version' }));
  expect(older.expiresAt).toBe(opened.expiresAt);
  for (const changed of [{ name: 'another-installed-name' }, { kind: 'mcp' as const }]) {
    r.store.state = { ...r.store.state, installs: [{ ...record, provenance: { ...record.provenance, ...changed } }] };
    await expect(
      r.inner.previewLink('project', { openedId: opened.openedId, target: projectTarget() }, caller),
    ).rejects.toMatchObject({ code: 'registry_install_conflict' });
  }
});

test('a download never overwrites a different signer at the same destination', async () => {
  const first = await linkWorld();
  const second = await linkWorld();
  const r = rig();
  r.clock.now = Date.parse(LINK_AT);
  const opened = await r.inner.openLink({ publisher: first.link.publisher, bundle: first.bundle }, caller);
  const preview = await r.inner.previewLink('project', { openedId: opened.openedId, target: projectTarget() }, caller);
  await r.inner.apply('project', { previewId: preview.previewId, secretBindings: {} }, caller, GOVERNANCE);
  const another = await r.inner.openLink({ publisher: second.link.publisher, bundle: second.bundle }, caller);
  await expect(
    r.inner.previewLink('project', { openedId: another.openedId, target: projectTarget() }, caller),
  ).rejects.toThrow('from a signed download link');
  expect(r.store.writes).toBe(1);
});

test('even a validly signed tool or plugin is refused before any download is held', async () => {
  const w = await linkWorld();
  const r = held();
  const { skill: _skill, ...base } = w.item.kind === 'skill' ? w.item : { ...w.item, skill: undefined };
  for (const kind of ['tool', 'plugin'] as const) {
    const item = SharedRegistryItemSchema.parse({
      ...base,
      kind,
      package: {
        source: {
          type: 'public',
          url: 'https://example.test/tool',
          namespace: 'example',
          revision: '1',
          signedByPerson: false,
        },
        pin: { digest: `sha256:${'a'.repeat(64)}`, size: 1, publishedAt: LINK_AT },
        license: 'MIT',
        parts: [{ id: 'tool', kind: 'tool', name: 'example', payload: {} }],
      },
    });
    const measured = await registryItemDigest(relayCrypto, item);
    if (measured === null) throw Error('test item failed');
    const link = { ...w.link, item: { ...w.link.item, kind, digest: measured.digest, size: measured.size } };
    const signed = await signRegistryLink(relayCrypto, w.identity, link);
    if (!signed.ok) throw Error('test signature failed');
    const bundle = SharedRegistryLinkBundleSchema.parse({ ...w.bundle, item, signedLink: signed.value });
    await expect(r.service.open({ publisher: link.publisher, bundle }, 'one')).rejects.toMatchObject({
      code: 'registry_not_installable',
    });
  }
  expect(() => r.service.get(`cip_${String(1).padStart(22, 'A')}`, 'one')).toThrow('The review ended');
});

test('an MCP link is stored without a profile using the ordinary public storage transaction', async () => {
  const w = await linkWorld();
  const { skill: _skill, ...base } = w.item.kind === 'skill' ? w.item : { ...w.item, skill: undefined };
  const item = {
    ...base,
    kind: 'mcp',
    harness: 'claude',
    mcp: { transport: 'command', command: 'npx', args: ['-y', 'example@1.0.0'], env: {} },
  } as const;
  const measured = await registryItemDigest(relayCrypto, SharedRegistryItemSchema.parse(item));
  if (measured === null) throw Error('test item failed');
  const link = {
    ...w.link,
    item: { ...w.link.item, kind: 'mcp', harness: 'claude', digest: measured.digest, size: measured.size },
  } as const;
  const signed = await signRegistryLink(relayCrypto, w.identity, link);
  if (!signed.ok) throw Error('test signature failed');
  const bundle = SharedRegistryLinkBundleSchema.parse({ ...w.bundle, item, signedLink: signed.value });
  const r = rig();
  r.clock.now = Date.parse(LINK_AT);
  const opened = await r.inner.openLink({ publisher: link.publisher, bundle }, caller);
  await expect(
    r.inner.previewLink('project', { openedId: opened.openedId, target: projectTarget() }, caller),
  ).rejects.toThrow('stored switched off');
  const preview = await r.inner.previewLink(
    'machine',
    { openedId: opened.openedId, target: { scope: 'machine' } },
    caller,
  );
  await r.inner.apply('machine', { previewId: preview.previewId, secretBindings: {} }, caller, GOVERNANCE);
  expect(r.fleet.proposed[0]).toMatchObject({ storeOnly: true });
});

test('the hand-off boundary admits only a signed bundle and pinned fingerprint, never fragment fields', async () => {
  const w = await linkWorld();
  expect(
    RegistryLinkOpenRequestSchema.safeParse({ publisher: w.link.publisher, bundle: w.bundle, key: 'A'.repeat(43) })
      .success,
  ).toBe(false);
});
