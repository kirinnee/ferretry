import { signedVersion } from './service-support.ts';
import { beforeAll, describe, expect, test } from 'bun:test';
import { SharedRegistryItemSchema, type SharedRegistryItem } from '../../../contract/wire/shared-registry.ts';
import type { RegistryPartProvider } from '../../../contract/items/parts.ts';
import { RegistryPartInstalls } from '../../../daemon/lib/registry-installs/parts.ts';
import { RegistryInstallRecordSchema } from '../../../daemon/lib/registry-installs/store.ts';
import { registryInstallRoutes } from '../../../daemon/lib/routes/registry-installs.ts';
import { REGISTRY_ID, newIdentity, skillItem } from '../../support/registry-fixtures.ts';
import { GOVERNANCE, projectTarget, request, rig, runtimeTarget, STEP_UP } from './service-support.ts';

let identity: Awaited<ReturnType<typeof newIdentity>>;
beforeAll(async () => {
  identity = await newIdentity();
});

function item(kind: 'tool' | 'plugin' = 'tool', publicSource = false): SharedRegistryItem {
  return SharedRegistryItemSchema.parse({
    format: 'ferretry-catalog-item',
    version: 1,
    publisher: identity.daemonId,
    registryId: REGISTRY_ID,
    itemId: `itm_${'t'.repeat(22)}`,
    itemVersion: 1,
    name: 'example-tool',
    summary: 'A tool with its skill',
    kind,
    package: {
      source: publicSource
        ? {
            type: 'public',
            url: 'https://example.invalid/tool',
            namespace: 'example/tool',
            revision: '1.0.0',
            signedByPerson: false,
          }
        : {
            type: 'registry',
            publisher: identity.daemonId,
            registryId: REGISTRY_ID,
            itemId: `itm_${'t'.repeat(22)}`,
            version: 1,
          },
      pin: { digest: `sha256:${'a'.repeat(64)}`, size: 100, publishedAt: '2026-10-31T09:00:00.000Z' },
      license: 'MIT',
      parts: [
        { id: 'program', kind: 'test.program', name: 'example-tool', payload: { command: 'example-tool' } },
        {
          id: 'skill',
          kind: 'test.skill',
          name: 'using-example-tool',
          payload: { path: 'SKILL.md', content: 'Use example-tool.' },
        },
      ],
    },
  });
}

function fixture(withParts = true) {
  const state = new Map<string, unknown>();
  const failures = new Set<string>();
  const providers = new Map<string, RegistryPartProvider>();
  const partWrites: string[] = [];
  for (const kind of ['test.program', 'test.skill'])
    providers.set(kind, {
      kind,
      prepare: async ({ part, target }) => {
        const before = state.get(kind);
        return {
          view: {
            destination: `${target.scope}:${kind}`,
            fingerprint: JSON.stringify(before ?? null),
            review: [{ label: 'Installs', text: JSON.stringify(part.payload), document: true }],
            warnings: [],
            placeholders: kind === 'test.program' ? ['TOOL_LOGIN'] : [],
          },
          apply: async () => {
            partWrites.push(`apply:${kind}`);
            state.set(kind, part.payload);
            if (failures.has(kind)) throw new Error('part failed');
            return part.payload;
          },
          rollback: async () => {
            if (before === undefined) state.delete(kind);
            else state.set(kind, before);
          },
        };
      },
      prepareRemove: async () => {
        const before = state.get(kind);
        return {
          apply: async () => {
            partWrites.push(`remove:${kind}`);
            state.delete(kind);
          },
          rollback: async () => {
            state.set(kind, before);
          },
        };
      },
    });
  const parts = new RegistryPartInstalls(kind => providers.get(kind));
  const r = rig(withParts ? { parts } : {});
  return { ...r, state, failures, providers, partWrites };
}

describe('signed package installs', () => {
  test('lists a receipt removed through its provider as removed instead of installed', async () => {
    const subject = fixture();
    const preview = await subject.service.preview('machine', await request(identity, item(), { scope: 'machine' }));
    await subject.service.apply(
      'machine',
      { previewId: preview.previewId, secretBindings: { TOOL_LOGIN: null } },
      GOVERNANCE,
    );
    expect((await subject.inner.list()).installs[0]?.removed).toBeUndefined();
    subject.providers.get('test.program')!.status = async () => 'removed';
    expect((await subject.inner.list()).installs[0]?.removed).toBe(true);
  });
  test('a signed code plugin is refused at preview and apply through the public address door', async () => {
    const subject = fixture();
    const target = { scope: 'machine' } as const;
    const signed = await request(identity, item('plugin'), target);
    await expect(
      subject.inner.preview('machine', signed, subject.service.caller, {
        fetchedFrom: 'https://example.org/export.json',
      }),
    ).rejects.toThrow('a registry you joined');
    const ordinary = await subject.service.preview('machine', signed);
    const held = subject.previews.get(ordinary.previewId, subject.service.caller.id, subject.clock.now);
    if (held.kind !== 'found') throw new Error('held preview missing');
    subject.previews.put({ ...held.preview, publicDoor: true }, subject.clock.now);
    await expect(
      subject.service.apply(
        'machine',
        { previewId: ordinary.previewId, secretBindings: { TOOL_LOGIN: null } },
        GOVERNANCE,
      ),
    ).rejects.toThrow('a registry you joined');
    expect(subject.partWrites).toEqual([]);
    expect(subject.store.writes).toBe(0);
  });

  test('a valid signer does not permit trusted-only parts through a public address', async () => {
    const subject = fixture();
    const provider = subject.providers.get('test.program');
    if (provider === undefined) throw new Error('provider missing');
    subject.providers.set('test.program', {
      ...provider,
      prepare: async input => {
        const prepared = await provider.prepare(input);
        return { ...prepared, view: { ...prepared.view, trustedSourceOnly: true } };
      },
    });
    await expect(
      subject.inner.preview(
        'machine',
        await request(identity, item('tool'), { scope: 'machine' }),
        subject.service.caller,
        { fetchedFrom: 'https://example.org/export.json' },
      ),
    ).rejects.toThrow('a registry you joined');
    expect(subject.partWrites).toEqual([]);
  });
  test.each([false, true])(
    'refuses review A after intermediate B adds a part (reviewed predecessor exists: %s)',
    async existing => {
      // Arrange
      const subject = fixture();
      const target = { scope: 'machine' } as const;
      const programOnly = (version: number) => {
        const candidate = item();
        if (candidate.kind !== 'tool') throw new Error('expected tool');
        candidate.itemVersion = version;
        candidate.package.parts = candidate.package.parts.filter(part => part.id === 'program');
        return candidate;
      };
      if (existing) {
        const original = await subject.service.preview('machine', await request(identity, programOnly(1), target));
        await subject.service.apply(
          'machine',
          { previewId: original.previewId, secretBindings: { TOOL_LOGIN: null } },
          GOVERNANCE,
        );
      }
      // A's version/revision is newer than B's, so neither downgrade guard can hide this race.
      const reviewA = await subject.service.preview(
        'machine',
        await request(identity, programOnly(3), target, { revision: 3 }),
      );
      const intermediate = item();
      intermediate.itemVersion = 2;
      const reviewB = await subject.service.preview(
        'machine',
        await request(identity, intermediate, target, { revision: 2 }),
      );
      const installedB = await subject.service.apply(
        'machine',
        { previewId: reviewB.previewId, secretBindings: { TOOL_LOGIN: null } },
        GOVERNANCE,
      );
      const ledger = structuredClone(subject.store.state);
      const parts = [...subject.state];
      const writes = [...subject.partWrites];
      const ledgerWrites = subject.store.writes;
      // Act
      const actual = subject.service.apply(
        'machine',
        { previewId: reviewA.previewId, secretBindings: { TOOL_LOGIN: null } },
        GOVERNANCE,
      );
      // Assert
      await expect(actual).rejects.toMatchObject({
        code: 'registry_install_conflict',
        message: 'This changed since you read it. Open it again.',
      });
      expect(subject.partWrites).toEqual(writes);
      expect([...subject.state]).toEqual(parts);
      expect(subject.store.writes).toBe(ledgerWrites);
      expect(subject.store.state).toEqual(ledger);
      const approvals = await subject.inner.approvedParts('test.skill');
      expect(approvals).toHaveLength(1);
      expect(approvals[0]?.installId).toBe(installedB.install.installId);
    },
  );

  test('replaces a machine package and its live approval as one install', async () => {
    // Arrange
    const subject = fixture();
    const target = { scope: 'machine' } as const;
    const first = await subject.service.preview('machine', await request(identity, item(), target));
    await subject.service.apply(
      'machine',
      { previewId: first.previewId, secretBindings: { TOOL_LOGIN: null } },
      GOVERNANCE,
    );
    const next = item();
    next.itemVersion = 2;
    const preview = await subject.service.preview('machine', await request(identity, next, target, { revision: 2 }));
    // Act
    await subject.service.apply(
      'machine',
      { previewId: preview.previewId, secretBindings: { TOOL_LOGIN: null } },
      GOVERNANCE,
    );
    // Assert
    expect(subject.store.state.installs).toHaveLength(1);
    expect(signedVersion((await subject.inner.approvedParts('test.program'))[0]?.provenance)).toBe(2);
  });

  test('refuses a skill at a machine target before writing', async () => {
    // Arrange
    const subject = fixture();
    // Act
    const actual = subject.service.preview(
      'machine',
      await request(identity, skillItem(identity.daemonId), { scope: 'machine' }),
    );
    // Assert
    await expect(actual).rejects.toMatchObject({ code: 'registry_not_installable' });
    expect(subject.store.writes).toBe(0);
    expect(subject.state.size).toBe(0);
  });

  test.each(['runtime', 'machine'] as const)(
    'refuses an incomplete %s package preview without a legacy write',
    async scope => {
      // Arrange
      const subject = fixture();
      const caller = { id: 'owner', mayListSecrets: true };
      const target = scope === 'machine' ? { scope } : runtimeTarget();
      const preview = await subject.inner.preview(scope, await request(identity, item(), target), caller);
      const held = subject.previews.get(preview.previewId, caller.id, subject.clock.now);
      if (held.kind !== 'found') throw new Error('expected the retained review');
      subject.previews.put({ ...held.preview, parts: undefined }, subject.clock.now);
      // Act
      const actual = subject.inner.apply(
        scope,
        { previewId: preview.previewId, secretBindings: { TOOL_LOGIN: null } },
        caller,
        GOVERNANCE,
      );
      // Assert
      await expect(actual).rejects.toMatchObject({ code: 'registry_not_installable' });
      expect(subject.store.writes).toBe(0);
      expect(subject.state.size).toBe(0);
    },
  );

  test('still shows the full review when a prior package cannot be reconstructed for a diff', async () => {
    // Arrange
    const subject = fixture();
    const target = projectTarget();
    const first = await subject.service.preview('project', await request(identity, item(), target));
    await subject.service.apply(
      'project',
      { previewId: first.previewId, secretBindings: { TOOL_LOGIN: null } },
      GOVERNANCE,
    );
    const previous = subject.store.state.installs[0]!;
    // A broken reader cannot supply the old content; changes are advisory, never an authority to write.
    subject.store.state = { ...subject.store.state, installs: [{ ...previous, package: undefined }] };
    const next = item();
    next.itemVersion = 2;
    // Act
    const preview = await subject.service.preview('project', await request(identity, next, target, { revision: 2 }));
    // Assert
    expect(preview.changes).toBeUndefined();
    expect(preview.review.some(entry => entry.text.includes('Use example-tool.'))).toBe(true);
    expect(subject.store.writes).toBe(1);
  });

  test.each(['package', 'skill'] as const)(
    'requires removal before a %s changes its published kind',
    async original => {
      // Arrange
      const subject = fixture();
      const packaged = item();
      const skill = skillItem(identity.daemonId);
      skill.itemId = packaged.itemId;
      const firstItem = original === 'package' ? packaged : skill;
      const next = original === 'package' ? skill : packaged;
      const first = await subject.service.preview('project', await request(identity, firstItem, projectTarget()));
      await subject.service.apply(
        'project',
        { previewId: first.previewId, secretBindings: original === 'package' ? { TOOL_LOGIN: null } : {} },
        GOVERNANCE,
      );
      next.itemVersion = 2;
      // Act
      const actual = subject.service.preview(
        'project',
        await request(identity, next, projectTarget(), { revision: 2 }),
      );
      // Assert
      await expect(actual).rejects.toMatchObject({ code: 'registry_install_conflict' });
      expect(subject.store.state.installs).toHaveLength(1);
      expect(subject.store.state.installs[0]?.provenance.kind).toBe(firstItem.kind);
      expect(subject.store.writes).toBe(1);
    },
  );

  test('exposes approval only after the whole package commits and ends it on removal', async () => {
    // Arrange
    const subject = fixture();
    const provider = subject.providers.get('test.program')!;
    const prepare = provider.prepare;
    let duringApply: unknown;
    provider.prepare = async input => {
      const prepared = await prepare(input);
      return {
        ...prepared,
        apply: async input => {
          const state = await prepared.apply(input);
          duringApply = await subject.inner.approvedParts('test.program');
          return state;
        },
      };
    };
    const preview = await subject.service.preview('machine', await request(identity, item(), { scope: 'machine' }));
    expect(await subject.inner.approvedParts('test.program')).toEqual([]);
    // Act
    const installed = await subject.service.apply(
      'machine',
      { previewId: preview.previewId, secretBindings: { TOOL_LOGIN: null } },
      GOVERNANCE,
    );
    const actual = await subject.inner.approvedParts('test.program');
    // Assert
    expect(duringApply).toEqual([]);
    expect(actual).toHaveLength(1);
    expect(actual[0]?.provenance.digest).toBe(preview.provenance.digest);
    expect(actual[0]?.part.payload).toEqual({ command: 'example-tool' });
    expect(Object.keys(actual[0]!).sort()).toEqual(['installId', 'part', 'provenance', 'target']);
    expect(await subject.inner.approvedParts('unknown')).toEqual([]);
    await subject.service.remove('machine', installed.install.installId, GOVERNANCE, STEP_UP);
    expect(await subject.inner.approvedParts('test.program')).toEqual([]);
  });
  test.each(['project', 'runtime', 'machine'] as const)(
    'reviews, installs and removes both parts through the existing %s service',
    async scope => {
      // Arrange
      const subject = fixture();
      const target =
        scope === 'project' ? projectTarget() : scope === 'runtime' ? runtimeTarget() : ({ scope: 'machine' } as const);
      const preview = await subject.service.preview(scope, await request(identity, item(), target));
      expect(subject.state.size).toBe(0);
      expect(preview.review.some(entry => entry.text.includes('Use example-tool.'))).toBe(true);
      expect(preview.review.filter(entry => entry.label.endsWith('destination'))).toHaveLength(2);
      expect(preview.secrets).toEqual([{ placeholder: 'TOOL_LOGIN', held: false }]);
      // Act
      const installed = await subject.service.apply(
        scope,
        { previewId: preview.previewId, secretBindings: { TOOL_LOGIN: 'ACME_TOKEN_OWN' } },
        GOVERNANCE,
      );
      expect(subject.store.state.installs[0]?.parts).toHaveLength(2);
      expect(RegistryInstallRecordSchema.safeParse(subject.store.state.installs[0]).success).toBe(true);
      expect(subject.state.size).toBe(2);
      expect(subject.store.state.pins[REGISTRY_ID]).toBe(identity.daemonId);
      await subject.service.remove(scope, installed.install.installId, GOVERNANCE, STEP_UP);
      // Assert
      expect(subject.state.size).toBe(0);
      expect(subject.store.state.installs).toEqual([]);
    },
  );

  test.each(['part', 'ledger'] as const)(
    'restores every part when the %s fails, with no install or publisher pin',
    async mode => {
      // Arrange
      const subject = fixture();
      const preview = await subject.service.preview('project', await request(identity, item(), projectTarget()));
      if (mode === 'part') subject.failures.add('test.skill');
      else
        subject.store.write = async () => {
          throw new Error('ledger failed');
        };
      // Act
      const actual = subject.service.apply(
        'project',
        { previewId: preview.previewId, secretBindings: { TOOL_LOGIN: null } },
        GOVERNANCE,
      );
      // Assert
      await expect(actual).rejects.toThrow(mode === 'part' ? 'part failed' : 'ledger failed');
      expect(subject.state.size).toBe(0);
      expect(subject.store.state.installs).toEqual([]);
      expect(subject.store.state.pins).toEqual({});
    },
  );

  test('refuses a changed part after review without writing the other part', async () => {
    // Arrange
    const subject = fixture();
    const preview = await subject.service.preview('project', await request(identity, item(), projectTarget()));
    subject.state.set('test.skill', 'local edit');
    // Act
    const actual = subject.service.apply(
      'project',
      { previewId: preview.previewId, secretBindings: { TOOL_LOGIN: null } },
      GOVERNANCE,
    );
    // Assert
    await expect(actual).rejects.toMatchObject({ code: 'registry_install_conflict' });
    expect([...subject.state]).toEqual([['test.skill', 'local edit']]);
  });

  test('compares the old package with an update and removes a part that was left out', async () => {
    // Arrange
    const subject = fixture();
    const first = await subject.service.preview('project', await request(identity, item(), projectTarget()));
    await subject.service.apply(
      'project',
      { previewId: first.previewId, secretBindings: { TOOL_LOGIN: null } },
      GOVERNANCE,
    );
    const next = item();
    if (next.kind !== 'tool') throw new Error('expected tool');
    next.itemVersion = 2;
    next.package.parts = next.package.parts.filter(part => part.id !== 'skill');
    const preview = await subject.service.preview(
      'project',
      await request(identity, next, projectTarget(), { revision: 2 }),
    );
    // Act
    await subject.service.apply(
      'project',
      { previewId: preview.previewId, secretBindings: { TOOL_LOGIN: null } },
      GOVERNANCE,
    );
    // Assert
    expect(preview.changes).toBeDefined();
    expect(subject.state.has('test.skill')).toBe(false);
    expect(subject.store.state.installs).toHaveLength(1);
    expect(signedVersion(subject.store.state.installs[0]?.provenance)).toBe(2);
  });

  test('refuses packages without an available part installer', async () => {
    // Arrange
    const subject = fixture(false);
    // Act
    const actual = subject.service.preview('project', await request(identity, item(), projectTarget()));
    // Assert
    await expect(actual).rejects.toMatchObject({ code: 'registry_not_installable' });
  });

  test('lists runtime targets without reaching a legacy item installer', async () => {
    // Arrange
    const subject = fixture();
    subject.fleet.api.runtimes = async () => {
      throw new Error('legacy installer must not be reached');
    };
    // Act
    const actual = await subject.inner.targets();
    // Assert
    expect(actual.runtimes).toHaveLength(4);
  });

  test('keeps a legacy target-reader failure visible when no package target reader exists', async () => {
    // Arrange
    const subject = fixture(false);
    subject.fleet.api.runtimes = async () => {
      throw new Error('targets unreadable');
    };
    // Act
    const actual = subject.inner.targets();
    // Assert
    await expect(actual).rejects.toThrow('targets unreadable');
  });

  test('refuses a package written for another runtime harness', async () => {
    // Arrange
    const subject = fixture();
    const candidate = item();
    candidate.harness = 'codex';
    // Act
    const actual = subject.service.preview('runtime', await request(identity, candidate, runtimeTarget()));
    // Assert
    await expect(actual).rejects.toMatchObject({ code: 'registry_not_installable' });
  });

  test('bounds distinct secret placeholders across all parts before showing a review', async () => {
    // Arrange
    const subject = fixture();
    const program = subject.providers.get('test.program')!;
    const prepare = program.prepare;
    program.prepare = async input => {
      const prepared = await prepare(input);
      return {
        ...prepared,
        view: { ...prepared.view, placeholders: Array.from({ length: 64 }, (_, index) => `PLACEHOLDER_${index}`) },
      };
    };
    const skill = subject.providers.get('test.skill')!;
    const prepareSkill = skill.prepare;
    skill.prepare = async input => {
      const prepared = await prepareSkill(input);
      return { ...prepared, view: { ...prepared.view, placeholders: ['ONE_MORE'] } };
    };
    // Act
    const actual = subject.service.preview('project', await request(identity, item(), projectTarget()));
    // Assert
    await expect(actual).rejects.toMatchObject({ code: 'registry_item_invalid' });
    expect(subject.state.size).toBe(0);
  });

  test('refuses public-list code plugins before a provider can write', async () => {
    // Arrange
    const subject = fixture();
    // Act
    const actual = subject.service.preview(
      'machine',
      await request(identity, item('plugin', true), { scope: 'machine' }),
    );
    // Assert
    await expect(actual).rejects.toMatchObject({ code: 'registry_not_installable' });
    expect(subject.state.size).toBe(0);
  });

  test.each(['project', 'runtime'] as const)('refuses a code plugin at a %s target', async scope => {
    // Arrange
    const subject = fixture();
    const target = scope === 'project' ? projectTarget() : runtimeTarget();
    // Act
    const actual = subject.service.preview(scope, await request(identity, item('plugin'), target));
    // Assert
    await expect(actual).rejects.toMatchObject({ code: 'registry_not_installable' });
    expect(subject.state.size).toBe(0);
  });

  test('enforces a part provider trusted-source requirement independently of the outer item kind', async () => {
    // Arrange
    const subject = fixture();
    const provider = subject.providers.get('test.program')!;
    const prepare = provider.prepare;
    provider.prepare = async input => {
      const prepared = await prepare(input);
      return { ...prepared, view: { ...prepared.view, trustedSourceOnly: true } };
    };
    // Act
    const actual = subject.service.preview(
      'machine',
      await request(identity, item('tool', true), { scope: 'machine' }),
    );
    // Assert
    await expect(actual).rejects.toMatchObject({ code: 'registry_not_installable' });
    expect(subject.state.size).toBe(0);
  });

  test.each(['plugin', 'provider'] as const)(
    'requires the existing passkey for a %s even from an ungoverned host route',
    async mode => {
      // Arrange
      const subject = fixture();
      const scope = 'machine';
      if (mode === 'provider') {
        const provider = subject.providers.get('test.program')!;
        const prepare = provider.prepare;
        provider.prepare = async input => {
          const prepared = await prepare(input);
          return { ...prepared, view: { ...prepared.view, requiresPasskey: true } };
        };
      }
      const caller = { id: 'host', mayListSecrets: true };
      const preview = await subject.inner.preview(
        scope,
        await request(
          identity,
          item(mode === 'plugin' ? 'plugin' : 'tool'),
          scope === 'machine' ? { scope: 'machine' } : projectTarget(),
        ),
        caller,
      );
      expect(subject.inner.requiresPasskey(preview.previewId, caller)).toBe(true);
      expect(subject.inner.requiresPasskey(preview.previewId, { ...caller, id: 'other' })).toBe(false);
      const route = registryInstallRoutes(subject.inner).find(
        entry => entry.method === 'POST' && entry.path === `/v1/registry-installs/${scope}`,
      )!;
      const body = { previewId: preview.previewId, secretBindings: { TOOL_LOGIN: null } };
      const context = {
        governance: { governed: false, decide: () => ({ allowed: true }) },
        params: new Map(),
        request: { headers: new Map(), query: new Map(), text: async () => JSON.stringify(body) },
      };
      // Act
      const refused = await route.handle(context as never);
      expect(refused.status).toBe(403);
      expect(subject.state.size).toBe(0);
      const installed = await route.handle({ ...context, claimFreshStepUp: () => true } as never);
      // Assert
      expect(installed.status).toBe(200);
      expect(subject.state.size).toBe(2);
      expect(subject.inner.requiresPasskey(preview.previewId, caller)).toBe(false);
    },
  );

  test('refuses a damaged package record rather than removing it as a legacy skill', async () => {
    // Arrange
    const subject = fixture();
    const preview = await subject.service.preview('project', await request(identity, item(), projectTarget()));
    await subject.service.apply(
      'project',
      { previewId: preview.previewId, secretBindings: { TOOL_LOGIN: null } },
      GOVERNANCE,
    );
    const record = subject.store.state.installs[0]!;
    // Act / Assert
    expect(RegistryInstallRecordSchema.safeParse({ ...record, parts: undefined }).success).toBe(false);
    expect(RegistryInstallRecordSchema.safeParse({ ...record, parts: [] }).success).toBe(false);
    expect(
      RegistryInstallRecordSchema.safeParse({
        ...record,
        parts: undefined,
        package: undefined,
        target: { scope: 'machine' },
        provenance: { ...record.provenance, kind: 'skill' },
      }).success,
    ).toBe(false);
    expect(
      RegistryInstallRecordSchema.safeParse({ ...record, provenance: { ...record.provenance, kind: 'skill' } }).success,
    ).toBe(false);
    expect(
      RegistryInstallRecordSchema.safeParse({ ...record, parts: [record.parts![0], record.parts![0]] }).success,
    ).toBe(false);
  });
});

test.each(['plugin', 'trusted-part'] as const)(
  'a public registry manifest refuses %s even when the package claims a private origin',
  async mode => {
    const subject = fixture();
    if (mode === 'trusted-part') {
      const provider = subject.providers.get('test.program')!;
      const prepare = provider.prepare;
      provider.prepare = async input => {
        const prepared = await prepare(input);
        return { ...prepared, view: { ...prepared.view, trustedSourceOnly: true } };
      };
    }
    const input = await request(identity, item(mode === 'plugin' ? 'plugin' : 'tool'), { scope: 'machine' });
    const { crypto } = await import('../../support/registry-fixtures.ts');
    const { signRegistryManifest } = await import('../../support/registry-crypto.ts');
    const signed = await signRegistryManifest(crypto, identity, {
      ...input.signedManifest.manifest,
      visibility: 'public',
    });
    if (!signed.ok) throw new Error(signed.reason);
    await expect(subject.service.preview('machine', { ...input, signedManifest: signed.value })).rejects.toMatchObject({
      code: 'registry_not_installable',
    });
    expect(subject.state.size).toBe(0);
  },
);
