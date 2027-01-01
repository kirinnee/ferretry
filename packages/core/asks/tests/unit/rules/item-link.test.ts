import { describe, it } from 'bun:test';
import should from 'should';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { AsksRulesFile } from '../../../contract/rules.ts';
import { RulesService } from '../../../daemon/lib/rules/service.ts';
import type { RuleAgenda } from '../../../daemon/lib/rules/agenda.ts';

const world = () => {
  const folder = new MemoryStateFolder();
  const state = folder.port([AsksRulesFile]);
  const open = new Set(['A1']);
  const removed: unknown[] = [];
  const notices: unknown[] = [];
  const told: string[] = [];
  const warnings: string[] = [];
  const closed: unknown[] = [];
  let failClear = false;
  let failRead = false;
  let failClose = false;
  let changed = 0;
  const agenda: RuleAgenda = {
    isOwnOpen: async (ferret, item) => {
      if (failRead) throw new Error('item unreadable');
      return ferret === 'lead' && open.has(item);
    },
    clearNotices: async (ferret, ids) => {
      if (failClear) throw new Error('notices unavailable');
      removed.push([ferret, ids]);
    },
    close: async (ferret, item, reason) => {
      if (failClose) throw new Error('item unavailable');
      closed.push([ferret, item, reason]);
      open.delete(item);
    },
  };
  const service = new RulesService({
    state,
    agenda,
    now: () => '2026-10-01T00:00:00Z',
    changed: () => {
      changed++;
    },
    warn: text => {
      warnings.push(text);
    },
    notices: {
      toOwner: async notice => {
        notices.push(notice);
      },
      toFerret: async (_ferret, text) => {
        told.push(text);
      },
    },
  });
  const add = (words = 'use plain words') => service.act('lead', 'ferret', { action: 'add', words });
  const link = () => service.act('lead', 'ferret', { action: 'on', item: 'A1' });
  return {
    service,
    state,
    open,
    removed,
    notices,
    told,
    warnings,
    closed,
    add,
    link,
    failRead: () => {
      failRead = true;
    },
    failClear: () => {
      failClear = true;
    },
    failClose: () => {
      failClose = true;
    },
    changes: () => changed,
  };
};

describe('linking rules to one item', () => {
  it('should retain the same item for a second rule and replacements, suppress notices, and close after the last decision', async () => {
    const w = world();
    await w.add();
    should(w.notices).have.length(1);
    should((await w.link()).agendaItem).equal('A1');
    should(w.removed).deepEqual([['lead', ['R1']]]);
    await w.add('use short sentences');
    const replace = await w.service.act('lead', 'ferret', { action: 'replace', id: 'R1', words: 'use concrete words' });
    should(replace.agendaItem).equal('A1');
    should(w.notices).have.length(1);
    await w.service.act('lead', 'owner', { action: 'approve', ids: ['R2'] });
    should(w.open.has('A1')).be.true();
    await w.service.act('lead', 'owner', { action: 'drop', id: 'R3' });
    should(w.open.has('A1')).be.false();
    should(w.closed).deepEqual([['lead', 'A1', 'withdrawn']]);
    const file = await w.state.read(AsksRulesFile, 'lead');
    should(file.ok && file.value?.agendaItem).equal(undefined);
    should(w.told).have.length(2);
    should(w.changes()).equal(6);
  });

  it('should refuse the owner, an unrelated or closed item and another ferret', async () => {
    const w = world();
    await w.add();
    await should(w.service.act('lead', 'owner', { action: 'on', item: 'A1' })).be.rejectedWith(
      'only the ferret itself chooses the item for its rules',
    );
    await should(w.service.act('other', 'ferret', { action: 'on', item: 'A1' })).be.rejectedWith(
      'raise an open got-it item of your own for your rules alone (it closes by itself when all are decided), then put them on it',
    );
    w.open.clear();
    await should(w.link()).be.rejectedWith(
      'raise an open got-it item of your own for your rules alone (it closes by itself when all are decided), then put them on it',
    );
    const noAgenda = new RulesService({ state: w.state, now: () => 'fixed' });
    await should(noAgenda.act('lead', 'ferret', { action: 'on', item: 'A1' })).be.rejectedWith(
      'raise an open got-it item of your own for your rules alone (it closes by itself when all are decided), then put them on it',
    );
  });

  it('should resume notices when the chosen item is closed or gone', async () => {
    const w = world();
    await w.add();
    await w.link();
    w.open.clear();
    should((await w.service.read('lead', false)).agendaItem).equal(undefined);
    await w.add('use metric units');
    should(w.notices).have.length(2);
  });

  it('should keep the decision if closing fails, and log failed notice cleanup', async () => {
    const w = world();
    await w.add();
    w.failClear();
    await w.link();
    w.failClose();
    const yes = await w.service.act('lead', 'owner', { action: 'approve', ids: ['R1'] });
    should(yes.inForce.map(rule => rule.id)).deepEqual(['R1']);
    should(w.warnings.join('\n')).containEql('notices could not be cleared');
    should(w.warnings.join('\n')).containEql('decision stands');
  });

  it('should close when the owner changes the final waiting rule, and keep approved rules editable', async () => {
    const w = world();
    await w.add();
    await w.link();
    await w.service.act('lead', 'owner', { action: 'replace', id: 'R1', words: 'use clear words' });
    should(w.open.has('A1')).be.false();
    should(w.closed).deepEqual([['lead', 'A1', 'approved']]);
    await w.service.act('lead', 'owner', { action: 'drop', id: 'R2' });
    should((await w.service.read('lead', false)).inForce).deepEqual([]);
  });

  it('should serialize a final yes with a new rule without losing the rule or reviving the old item', async () => {
    const w = world();
    await w.add();
    await w.link();
    await Promise.all([
      w.service.act('lead', 'owner', { action: 'approve', ids: ['R1'] }),
      w.add('always use metric units'),
    ]);
    const read = await w.service.read('lead', false);
    should(read.waiting.map(rule => rule.id)).deepEqual(['R2']);
    should(read.agendaItem).equal(undefined);
    should(w.notices).have.length(2);
  });
  it('should treat an unreadable item as unlinked and retain ordinary notices', async () => {
    const w = world();
    await w.add();
    await w.link();
    w.failRead();
    await w.add('always use metric units');
    should(w.notices).have.length(2);
    should(w.warnings.join('\n')).containEql('rules item could not be read');
  });

  it('should refuse a link with no waiting rule and leave the item open, even after all rules were approved', async () => {
    const w = world();
    await should(w.link()).be.rejectedWith('write the rule first, then put its waiting words on your item');
    should(w.open.has('A1')).be.true();
    should(w.closed).deepEqual([]);
    await w.add();
    await w.service.act('lead', 'owner', { action: 'approve', ids: ['R1'] });
    await should(w.link()).be.rejectedWith('write the rule first, then put its waiting words on your item');
    should(w.open.has('A1')).be.true();
    const file = await w.state.read(AsksRulesFile, 'lead');
    should(file.ok && file.value?.agendaItem).equal(undefined);
  });

  it('should tell the owner when a ferret drops an approved rule while its item shows other waiting rules', async () => {
    const w = world();
    await w.add();
    await w.service.act('lead', 'owner', { action: 'approve', ids: ['R1'] });
    await w.add('use metric units');
    await w.link();
    const before = w.notices.length;
    await w.service.act('lead', 'ferret', { action: 'drop', id: 'R1' });
    should(w.notices).have.length(before + 1);
    should(w.notices.at(-1))
      .have.property('key')
      .match(/:drop:R1:/u);
    should(w.open.has('A1')).be.true();
    should((await w.service.read('lead', false)).waiting.map(rule => rule.id)).deepEqual(['R2']);
  });

  it('should close truthfully after the final waiting rule is dropped by the ferret, and still raise its notice', async () => {
    const w = world();
    await w.add();
    await w.link();
    await w.service.act('lead', 'ferret', { action: 'drop', id: 'R1' });
    should(w.closed).deepEqual([['lead', 'A1', 'withdrawn']]);
    should(w.notices).have.length(2);
  });

  it('should refuse to link a damaged rules file without overwriting it', async () => {
    const w = world();
    const service = new RulesService({
      state: { ...w.state, read: async () => ({ ok: false, error: { sentence: 'rules damaged' } }) } as never,
      agenda: { isOwnOpen: async () => true } as never,
      now: () => 'fixed',
    });
    await should(service.act('lead', 'ferret', { action: 'on', item: 'A1' })).be.rejectedWith('rules damaged');
  });
});
