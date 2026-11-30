import { describe, it } from 'bun:test';
import should from 'should';
import { type HostDocumentRead, type HostHarnessScan } from '../../../daemon/lib/account/import.ts';
import {
  mergeImport,
  mergeImportRecord,
  planImport,
  planImportRefusing,
} from '../../../daemon/lib/account/import-plan.ts';
import { REAL_KITS } from '../../support/real-kits.ts';
import type { AccountModel } from '../../../daemon/lib/account/schema.ts';

const KITS = REAL_KITS;
const digest = (text: string): string => String(Bun.hash(text));
const text = (source: string, body: string): HostDocumentRead => ({
  kind: 'text',
  source,
  text: body,
  bytes: body.length,
});

const NAMES = ['alpha', 'bravo', 'charlie'];

/** Synthetic Claude host: the same words and settings every time, and whichever skill folders the test gives it. */
const host = (skills: readonly string[]): HostHarnessScan => ({
  harness: 'claude',
  command: '/bin/claude',
  login: { state: 'signed-in' },
  instructions: text('/h/CLAUDE.md', '# words\n'),
  settings: text('/h/settings', JSON.stringify({ model: 'claude-opus-5' })),
  skills: skills.map(item => ({ item, source: `/h/skills/${item}`, digest: `digest-${item}` })),
  missingCommands: [],
  problems: [],
});

/**
 * A machine shaped like a set-up one: an earlier import that took NO skills, plus a profile and a runtime the person made
 * by hand (`ferretry-claude` / `claude-you`) that the import never knew.
 */
const setUp = (forgetProfile: boolean) => {
  const first = planImport([host([])], { kits: KITS, digest });
  const imported = mergeImport(undefined, first);
  const login = Object.keys(imported.credentials)[0] as string;
  const existing = {
    ...imported,
    profiles: { ...imported.profiles, 'by-hand': { layers: ['modelSets/claude-models'] } },
    runtimes: { ...imported.runtimes, 'claude-you': { credential: login, profile: 'by-hand' } },
  } as unknown as AccountModel;
  const record = mergeImportRecord(first);
  return { existing, record: forgetProfile ? { ...record, profiles: undefined } : record, imported };
};

describe('planImport — a repeat import on a machine that already has runtimes of the harness (skills backfill)', () => {
  for (const forgetProfile of [false, true]) {
    describe(forgetProfile ? 'when the record names no profile' : 'when the record names its profile', () => {
      const plan = () => {
        const { existing, record } = setUp(forgetProfile);
        return {
          existing,
          record,
          plan: planImport([host(NAMES)], {
            kits: KITS,
            digest,
            existing,
            record: record as never,
            include: ['claude'],
            only: 'skills',
          }),
        };
      };

      it('should add the skills layer to EVERY profile a runtime of the harness uses, and nothing else', () => {
        const { existing, plan: planned } = plan();
        const skillsLayer = 'skills/claude-skills';
        should(planned.components.map(item => `${item.kind}/${item.name}`)).deepEqual([skillsLayer]);
        const used = [...new Set(Object.values(existing.runtimes).map(runtime => runtime.profile))].toSorted();
        should(Object.keys(planned.profiles).toSorted()).deepEqual(used);
        for (const [name, profile] of Object.entries(planned.profiles)) {
          const before = existing.profiles[name]?.layers ?? [];
          should(profile.layers.filter(layer => !before.includes(layer))).deepEqual([skillsLayer]);
          should(before.every(layer => profile.layers.includes(layer))).equal(true);
        }
      });

      it('should say what it left out and take no other part (the host settings changed since the last import)', () => {
        const { existing, record } = plan();
        const changed = {
          ...host(NAMES),
          settings: text('/h/settings', JSON.stringify({ model: 'claude-opus-5', theme: 'dark' })),
        };
        const options = { kits: KITS, digest, existing, record: record as never, include: ['claude' as const] };
        const flagged = planImport([changed], { ...options, only: 'skills' });
        should(flagged.notes.map(note => note.text)).containEql(
          'Not imported (--only skills): settings/claude-settings.',
        );
        should(flagged.updates).deepEqual([]);
        should(flagged.components.map(item => `${item.kind}/${item.name}`)).deepEqual(['skills/claude-skills']);
        // The same link WITHOUT the flag still offers that update: the flag is what keeps it out.
        should(planImport([changed], options).updates.map(update => update.reference)).containEql(
          'settings/claude-settings',
        );
      });

      it('should create no runtime, no login and no new profile', () => {
        const { plan: planned } = plan();
        should(planned.runtimes).deepEqual({});
        should(planned.credentials).deepEqual({});
        should(planned.loginEnvs).deepEqual([]);
      });

      it('should add nothing the second time', () => {
        const { existing, plan: planned } = plan();
        const merged = mergeImport(existing, planned);
        const again = planImport([host(NAMES)], {
          kits: KITS,
          digest,
          existing: merged,
          record: mergeImportRecord(planned) as never,
          include: ['claude'],
          only: 'skills',
        });
        should(again.components).deepEqual([]);
        should(again.profiles).deepEqual({});
        should(again.runtimes).deepEqual({});
        should(again.updates).deepEqual([]);
      });
    });
  }

  it('should leave out a NEW host setting too, and say so', () => {
    const bare = { ...host([]), settings: { kind: 'absent', source: '/h/settings' } } as unknown as HostHarnessScan;
    const first = planImport([bare], { kits: KITS, digest });
    const planned = planImport([host(NAMES)], {
      kits: KITS,
      digest,
      existing: mergeImport(undefined, first),
      record: mergeImportRecord(first) as never,
      include: ['claude'],
      only: 'skills',
    });
    should(planned.components.map(item => `${item.kind}/${item.name}`)).deepEqual(['skills/claude-skills']);
    should(planned.notes.map(note => note.text)).matchAny(/^Not imported \(--only skills\): settings\/claude-settings/);
  });

  it('should refuse --only skills for ANY caller on a machine that is not set up yet', () => {
    should(() =>
      planImportRefusing(sentence => new Error(sentence), [host(NAMES)], { kits: KITS, digest, only: 'skills' }),
    ).throw(/already set up/);
  });

  it('should still add a second runtime when the person asked for one', () => {
    const { existing, record } = setUp(true);
    const planned = planImport([host(NAMES)], {
      kits: KITS,
      digest,
      existing,
      record: record as never,
      include: ['claude'],
      addDuplicates: ['claude'],
    });
    should(Object.keys(planned.runtimes)).deepEqual(['claude-default-2']);
  });
});
