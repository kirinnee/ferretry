import { describe, expect, test } from 'bun:test';
import { RegistryPartInstalls } from '../../../daemon/lib/registry-installs/parts.ts';
import type { RegistryPartProvider, RegistryPartReceipt } from '../../../contract/items/parts.ts';
import type { RegistryPart } from '../../../contract/items/package.ts';
import type { RegistryProvenance } from '../../../contract/wire/registry-install.ts';

const target = { scope: 'project', projectRoot: '/project', harness: 'claude' } as const;
const provenance: RegistryProvenance = {
  source: 'registry',
  publisher: `fy_daemon_${'A'.repeat(43)}`,
  publisherName: 'Publisher',
  registryId: `cat_${'B'.repeat(22)}`,
  registryName: 'Tools',
  itemId: `itm_${'C'.repeat(22)}`,
  kind: 'tool',
  name: 'gh',
  version: 1,
  digest: `sha256:${'0'.repeat(64)}`,
};
const part = (id: string): RegistryPart => ({ id, kind: `test.${id}`, name: id, payload: { version: 1 } });
const receipt = (id: string): RegistryPartReceipt => ({ part: part(id), target, state: { version: 1 } });

function fixture() {
  const state = new Map<string, unknown>();
  const log: string[] = [];
  const failures = new Set<string>();
  const providers = new Map<string, RegistryPartProvider>();
  function provider(id: string): RegistryPartProvider {
    const candidate: RegistryPartProvider = {
      kind: `test.${id}`,
      prepare: async ({ part: input, previous }) => {
        log.push(`prepare:${id}:${previous === undefined ? 'new' : 'replace'}`);
        const before = state.get(id);
        return {
          view: {
            destination: failures.has('collision') ? 'same-place' : id,
            fingerprint: JSON.stringify(before ?? null),
            review: [],
            warnings: [],
            placeholders: [],
            ...(failures.has('trusted') ? { trustedSourceOnly: true } : {}),
          },
          apply: async () => {
            log.push(`apply:${id}`);
            state.set(id, input.payload);
            if (failures.has(`apply:${id}`)) throw new Error(`failed ${id}`);
            if (failures.has('receipt')) return undefined as never;
            return input.payload;
          },
          rollback: async () => {
            log.push(`rollback:${id}`);
            if (before === undefined) state.delete(id);
            else state.set(id, before);
            if (failures.has(`rollback:${id}`)) throw new Error(`restore failed ${id}`);
          },
        };
      },
      prepareRemove: async () => {
        log.push(`prepare-remove:${id}`);
        const before = state.get(id);
        return {
          apply: async () => {
            log.push(`remove:${id}`);
            state.delete(id);
            if (failures.has(`remove:${id}`)) throw new Error(`remove failed ${id}`);
          },
          rollback: async () => {
            log.push(`restore:${id}`);
            state.set(id, before);
          },
        };
      },
    };
    providers.set(candidate.kind, candidate);
    return candidate;
  }
  provider('program');
  provider('skill');
  provider('old');
  const subject = new RegistryPartInstalls(kind => providers.get(kind));
  return { subject, state, log, failures, providers, provider };
}

describe('atomic package parts', () => {
  test('a part that becomes trusted-only at apply is refused before the first write through the public door', async () => {
    const { subject, failures, state, log } = fixture();
    const plan = await subject.preview([part('program'), part('skill')], target);
    failures.add('trusted');
    await expect(
      subject.install(
        plan,
        {},
        provenance,
        undefined,
        async () => {
          throw new Error('must not persist');
        },
        true,
      ),
    ).rejects.toThrow('a registry you joined');
    expect(state.size).toBe(0);
    expect(log.some(line => line.startsWith('apply:'))).toBe(false);
  });
  test('prepares every part before writing and records both receipts as one install', async () => {
    // Arrange
    const { subject, state, log } = fixture();
    const plan = await subject.preview([part('program'), part('skill')], target);
    expect(state.size).toBe(0);
    // Act
    const actual = await subject.install(plan, {}, provenance, undefined, async receipts => {
      log.push('persist');
      return receipts;
    });
    // Assert
    expect(actual).toEqual([receipt('program'), receipt('skill')]);
    expect(log.slice(-5)).toEqual([
      'prepare:program:new',
      'prepare:skill:new',
      'apply:program',
      'apply:skill',
      'persist',
    ]);
    expect(state.size).toBe(2);
  });

  test('restores the program and a skill that threw after a partial write', async () => {
    // Arrange
    const { subject, state, failures, log } = fixture();
    const plan = await subject.preview([part('program'), part('skill')], target);
    failures.add('apply:skill');
    // Act
    const actual = subject.install(plan, {}, provenance, undefined, async () => {
      throw new Error('must not persist');
    });
    // Assert
    await expect(actual).rejects.toThrow('failed skill');
    expect(state.size).toBe(0);
    expect(log.slice(-2)).toEqual(['rollback:skill', 'rollback:program']);
  });

  test('restores replaced bytes and all parts when the install ledger cannot be written', async () => {
    // Arrange
    const { subject, state } = fixture();
    state.set('program', { version: 0 });
    const plan = await subject.preview([part('program'), part('skill')], target, [receipt('program')]);
    // Act
    const actual = subject.install(plan, {}, provenance, undefined, async () => {
      throw new Error('disk failed');
    });
    // Assert
    await expect(actual).rejects.toThrow('disk failed');
    expect([...state]).toEqual([['program', { version: 0 }]]);
  });

  test('continues restoring the other parts if one rollback fails, and reports both errors', async () => {
    // Arrange
    const { subject, failures, state, log } = fixture();
    const plan = await subject.preview([part('program'), part('skill')], target);
    failures.add('apply:skill');
    failures.add('rollback:skill');
    // Act
    const actual = subject.install(plan, {}, provenance, undefined, async () => undefined);
    // Assert
    await expect(actual).rejects.toBeInstanceOf(AggregateError);
    expect(log.slice(-2)).toEqual(['rollback:skill', 'rollback:program']);
    expect(state.size).toBe(0);
  });

  test.each(['missing', 'mismatched'])('refuses a %s provider before writing any part', async mode => {
    // Arrange
    const { subject, providers, state } = fixture();
    if (mode === 'missing') providers.delete('test.skill');
    else providers.set('test.skill', providers.get('test.program')!);
    // Act
    const actual = subject.preview([part('program'), part('skill')], target);
    // Assert
    await expect(actual).rejects.toMatchObject({ code: 'registry_kind_unavailable' });
    expect(state.size).toBe(0);
  });

  test.each(['id', 'destination'])('refuses colliding part %s values before writing', async mode => {
    // Arrange
    const { subject, failures, state } = fixture();
    if (mode === 'destination') failures.add('collision');
    const parts = mode === 'id' ? [part('program'), part('program')] : [part('program'), part('skill')];
    // Act
    const actual = subject.preview(parts, target);
    // Assert
    await expect(actual).rejects.toMatchObject({ code: 'registry_install_conflict' });
    expect(state.size).toBe(0);
  });

  test.each(['provider', 'target'])('refuses changing a previous part %s without removing it', async mode => {
    // Arrange
    const { subject } = fixture();
    const previous = receipt('program');
    if (mode === 'provider') previous.part.kind = 'test.other';
    else previous.target = { ...target, projectRoot: '/elsewhere' };
    // Act
    const actual = subject.preview([part('program')], target, [previous]);
    // Assert
    await expect(actual).rejects.toMatchObject({ code: 'registry_install_conflict' });
  });

  test.each(['provider', 'destination'])('refuses a changed %s after review, before writing', async mode => {
    // Arrange
    const { subject, state, provider, log } = fixture();
    const plan = await subject.preview([part('program'), part('skill')], target);
    if (mode === 'provider') provider('skill');
    else state.set('skill', { changed: true });
    // Act
    const actual = subject.install(plan, {}, provenance, undefined, async () => undefined);
    // Assert
    await expect(actual).rejects.toMatchObject({ code: 'registry_install_conflict' });
    expect(log.some(value => value.startsWith('apply:'))).toBe(false);
  });

  test('removes stale parts in the update transaction and restores them on failure', async () => {
    // Arrange
    const { subject, state, log, failures } = fixture();
    state.set('old', { old: true });
    const plan = await subject.preview([part('program')], target, [receipt('old')]);
    failures.add('apply:program');
    // Act
    const actual = subject.install(plan, {}, provenance, undefined, async () => undefined);
    // Assert
    await expect(actual).rejects.toThrow('failed program');
    expect([...state]).toEqual([['old', { old: true }]]);
    expect(log).toContain('prepare-remove:old');
    expect(log.slice(-2)).toEqual(['rollback:program', 'restore:old']);
  });

  test('rolls back a provider that returned an invalid durable receipt', async () => {
    // Arrange
    const { subject, state, failures } = fixture();
    const plan = await subject.preview([part('program')], target);
    failures.add('receipt');
    // Act
    const actual = subject.install(plan, {}, provenance, undefined, async () => undefined);
    // Assert
    await expect(actual).rejects.toThrow();
    expect(state.size).toBe(0);
  });

  test('removes every part before forgetting its install record', async () => {
    // Arrange
    const { subject, state, log } = fixture();
    state.set('program', 1);
    state.set('skill', 1);
    // Act
    const actual = await subject.remove([receipt('program'), receipt('skill')], async () => {
      log.push('forget');
      return 'removed';
    });
    // Assert
    expect(actual).toBe('removed');
    expect(state.size).toBe(0);
    expect(log).toEqual(['prepare-remove:program', 'prepare-remove:skill', 'remove:program', 'remove:skill', 'forget']);
  });

  test.each(['part', 'ledger'])('restores removals when the %s fails', async mode => {
    // Arrange
    const { subject, state, failures } = fixture();
    state.set('program', 1);
    state.set('skill', 1);
    if (mode === 'part') failures.add('remove:skill');
    // Act
    const actual = subject.remove([receipt('program'), receipt('skill')], async () => {
      throw new Error('ledger failed');
    });
    // Assert
    await expect(actual).rejects.toThrow(mode === 'part' ? 'remove failed skill' : 'ledger failed');
    expect([...state].sort()).toEqual([
      ['program', 1],
      ['skill', 1],
    ]);
  });
});

test('the held part review forwards the owner’s replace-edits choice at preview and apply only when chosen', async () => {
  for (const choice of [undefined, true] as const) {
    const seen: unknown[] = [];
    const provider: RegistryPartProvider = {
      kind: 'test.choice',
      prepare: async input => {
        seen.push(input.replaceEdited);
        return {
          view: { destination: 'choice', fingerprint: 'one', review: [], warnings: [], placeholders: [] },
          apply: async () => ({}),
          rollback: async () => {},
        };
      },
      prepareRemove: async () => ({ apply: async () => {}, rollback: async () => {} }),
    };
    const service = new RegistryPartInstalls(() => provider);
    const plan = await service.preview(
      [{ id: 'choice', kind: provider.kind, name: 'Choice', payload: {} }],
      target,
      [],
      choice,
    );
    await service.install(plan, {}, provenance, undefined, async () => {});
    expect(seen).toEqual([choice, choice]);
  }
});

describe('a removal that commits', () => {
  const removable = (committed: string[]): RegistryPartProvider => ({
    kind: 'test.gone',
    prepare: async () => ({
      view: { destination: 'gone', fingerprint: 'one', review: [], warnings: [], placeholders: [] },
      apply: async () => ({}),
      rollback: async () => {},
    }),
    prepareRemove: async () => ({
      apply: async () => {},
      rollback: async () => {},
      committed: async () => {
        committed.push('gone');
      },
    }),
  });
  const gone = { part: { id: 'gone', kind: 'test.gone', name: 'gone', payload: {} }, target, state: {} };

  test('tells each removal once the record is written, never before', async () => {
    const committed: string[] = [];
    const service = new RegistryPartInstalls(() => removable(committed));
    await service.remove([gone], async () => {
      expect(committed).toEqual([]);
    });
    expect(committed).toEqual(['gone']);
  });

  test('tells it nothing when the record could not be written', async () => {
    const committed: string[] = [];
    const service = new RegistryPartInstalls(() => removable(committed));
    await expect(
      service.remove([gone], async () => {
        throw new Error('disk full');
      }),
    ).rejects.toThrow('disk full');
    expect(committed).toEqual([]);
  });

  test('a removal that cannot tell its owner does not undo the removal', async () => {
    const service = new RegistryPartInstalls(() => ({
      ...removable([]),
      prepareRemove: async () => ({
        apply: async () => {},
        rollback: async () => {},
        committed: async () => {
          throw new Error('hold record unreadable');
        },
      }),
    }));
    await expect(service.remove([gone], async () => 'written')).resolves.toBe('written');
  });
});
