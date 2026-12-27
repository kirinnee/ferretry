import { describe, it } from 'bun:test';
import { widenedLimits } from '../../../../plugins/projects/contract/projects.upgrade.ts';
import { PROJECTS_STATE } from '../../../../plugins/projects/contract/state-def.ts';
import should from 'should';
import { compareForms, compareLooks, type FormEntry, type FormsLook } from '../../../src/lib/update/forms.ts';

const db = (userVersion: number, schema = 'a'): FormEntry => ({ kind: 'database', userVersion, schema });
const doc = (format: number | null, ending: 'json' | 'jsonl' = 'json'): FormEntry => ({
  kind: 'document',
  ending,
  format,
});
const look = (entries: Record<string, FormEntry>): FormsLook => ({ entries });

const BEFORE = look({
  'conversation/index.sqlite': db(3),
  'ferrets/registry.json': doc(2),
  'kernel/identity.json': doc(null),
  'kernel/fence-departed/a.json': doc(null),
  'ferrets/log.jsonl': doc(1, 'jsonl'),
});

describe('compareForms — what counts as a changed form', () => {
  it('the same home is the same', () => {
    should(compareForms(BEFORE, structuredClone(BEFORE))).deepEqual({ same: true });
  });

  it('files with no format in BOTH looks are the same, and every start makes new files of known kinds', () => {
    const after = structuredClone(BEFORE);
    after.entries['kernel/fence-departed/b.json'] = doc(null);
    after.entries['kernel/fence-departed/c.json'] = doc(null);
    after.entries['ferrets/other.json'] = doc(2);
    after.entries['ferrets/log-2.jsonl'] = doc(1, 'jsonl');
    should(compareForms(BEFORE, after)).deepEqual({ same: true });
  });

  it('a stored file that went away is not a changed form, unless it said a format or was a database', () => {
    const noFormat = structuredClone(BEFORE);
    delete noFormat.entries['kernel/fence-departed/a.json'];
    should(compareForms(BEFORE, noFormat).same).equal(true);
    const gone = structuredClone(BEFORE);
    delete gone.entries['ferrets/registry.json'];
    should(compareForms(BEFORE, gone)).match({
      same: false,
      reason: /ferrets\/registry\.json was stored in format 2 and is gone/u,
    });
    const dropped = structuredClone(BEFORE);
    delete dropped.entries['conversation/index.sqlite'];
    should(compareForms(BEFORE, dropped)).match({
      same: false,
      reason: /database conversation\/index\.sqlite is gone/u,
    });
  });

  for (const [name, change, reason] of [
    [
      'a format that appears',
      (e: Record<string, FormEntry>) => (e['kernel/identity.json'] = doc(1)),
      /now says its format/u,
    ],
    [
      'a format that goes away',
      (e: Record<string, FormEntry>) => (e['ferrets/registry.json'] = doc(null)),
      /no longer says its format/u,
    ],
    [
      'a format that changes number',
      (e: Record<string, FormEntry>) => (e['ferrets/registry.json'] = doc(3)),
      /from format 2 to 3/u,
    ],
    [
      'a database whose version changed',
      (e: Record<string, FormEntry>) => (e['conversation/index.sqlite'] = db(4)),
      /another schema/u,
    ],
    [
      'a database whose schema changed',
      (e: Record<string, FormEntry>) => (e['conversation/index.sqlite'] = db(3, 'b')),
      /another schema/u,
    ],
    [
      'a new database',
      (e: Record<string, FormEntry>) => (e['mail/box.sqlite'] = db(1)),
      /a new database, mail\/box\.sqlite/u,
    ],
    [
      'a new file that is the first of its kind in its folder',
      (e: Record<string, FormEntry>) => (e['kernel/new.jsonl'] = doc(1, 'jsonl')),
      /a new kind of stored file, kernel\/new\.jsonl in format 1/u,
    ],
    [
      'a new folder with stored files',
      (e: Record<string, FormEntry>) => (e['vault/keys.json'] = doc(null)),
      /a new kind of stored file, vault\/keys\.json/u,
    ],
    [
      'a new file whose format differs from every file of its ending in the folder',
      (e: Record<string, FormEntry>) => (e['ferrets/new.json'] = doc(5)),
      /a new kind of stored file, ferrets\/new\.json in format 5/u,
    ],
  ] as const) {
    it(`${name} is a changed form`, () => {
      const after = structuredClone(BEFORE);
      change(after.entries);
      const verdict = compareForms(BEFORE, after);
      should(verdict.same).equal(false);
      should(verdict).match({ reason });
      should(verdict).not.have.property('unchecked');
      // Only a NEW thing is marked as added; a changed or missing old thing never is. Same verdict (same: false) either way.
      if (name.startsWith('a new ')) should(verdict).match({ added: true });
      else should(verdict).not.have.property('added');
    });
  }
});

describe('compareForms — the added mark is only for a verdict that found NOTHING old changed', () => {
  it('a changed old form AND an added database: the old form is judged first, and the verdict carries no added mark', () => {
    const after = structuredClone(BEFORE);
    after.entries['ferrets/registry.json'] = doc(3);
    after.entries['mail/box.sqlite'] = db(1);
    const verdict = compareForms(BEFORE, after);
    should(verdict).match({ same: false, reason: /from format 2 to 3/u });
    should(verdict).not.have.property('added');
    should(verdict).not.have.property('unchecked');
  });

  it('a gone format, a gone database and a form stored another way carry no added mark', () => {
    const gone = structuredClone(BEFORE);
    delete gone.entries['ferrets/registry.json'];
    should(compareForms(BEFORE, gone)).match({ same: false, reason: /was stored in format 2 and is gone/u });
    should(compareForms(BEFORE, gone)).not.have.property('added');
    const dropped = structuredClone(BEFORE);
    delete dropped.entries['conversation/index.sqlite'];
    should(compareForms(BEFORE, dropped)).not.have.property('added');
    const other = structuredClone(BEFORE);
    other.entries['ferrets/registry.json'] = db(1);
    const verdict = compareForms(BEFORE, other);
    should(verdict).match({ same: false, reason: /ferrets\/registry\.json is stored another way/u });
    should(verdict).not.have.property('added');
  });
});

describe('compareLooks — a look that was not made never passes', () => {
  it('is "could not check", never "changed", when a look is missing or unreadable', () => {
    const ok = { ok: true, look: BEFORE } as const;
    should(compareLooks(undefined, ok)).match({ same: false, unchecked: true });
    should(compareLooks({ unreadable: 'EACCES' }, ok)).match({ same: false, unchecked: true, reason: /EACCES/u });
    should(compareLooks(BEFORE, { ok: false, why: 'a database would not open' })).match({
      same: false,
      unchecked: true,
    });
    should(compareLooks(BEFORE, ok)).deepEqual({ same: true });
    should(compareLooks(undefined, ok)).not.have.property('added');
    should(compareLooks({ unreadable: 'EACCES' }, ok)).not.have.property('added');
    should(compareLooks(BEFORE, { ok: false, why: 'x' })).not.have.property('added');
  });

  it('the registry of projects is a changed form from 1 to 2, so an update that broke off keeps the NEW programs over a list of 500', () => {
    const was = look({ 'projects/projects.json': doc(1) });
    const now = look({ 'projects/projects.json': doc(PROJECTS_STATE.format) });
    should(PROJECTS_STATE.format).equal(2);
    should(compareForms(was, now)).deepEqual({
      same: false,
      reason: 'projects/projects.json changed from format 1 to 2',
    });
    // The step hands the old body on as it is; a body with no projects list is refused.
    const body = { projects: [{ id: 'p' }], tombstones: [] };
    should(widenedLimits(body)).deepEqual(body);
    should(() => widenedLimits({})).throw();
  });
});
