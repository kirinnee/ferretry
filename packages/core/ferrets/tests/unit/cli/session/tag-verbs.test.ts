import { describe, expect, test } from 'bun:test';
import type { FerretSummary } from '../../../../contract/index.ts';
import type { TagChange } from '../../../../cli/lib/session/ports.ts';
import { SessionPresenter } from '../../../../cli/lib/session/presenter.ts';
import { selectSessions } from '../../../../cli/lib/session/selection.ts';
import { TagController } from '../../../../cli/lib/session/tag-controller.ts';
import { ferretSummary } from '../../daemon/support/calls.ts';

const beds = ferretSummary('f1', {
  name: 'juniper',
  tags: ['garden', 'shop'],
  tagsByAgents: ['shop'],
} as Partial<FerretSummary>);
const till = ferretSummary('f2', { name: 'moss', tags: ['shop'] } as Partial<FerretSummary>);
const bare = ferretSummary('f3', { name: 'reed' });

const rig = (own?: string, fleet: readonly FerretSummary[] = [beds, till, bare]) => {
  const sent: { readonly to: string; readonly change: TagChange }[] = [];
  const out: string[] = [];
  const presenter = new SessionPresenter({ out: (line: string) => out.push(line) } as never);
  Object.assign(presenter, {
    lines: (lines: string[]) => out.push(...lines),
    json: (value: unknown) => out.push(JSON.stringify(value)),
  });
  const api = {
    list: async () => fleet,
    get: async (to: string) => fleet.find(each => each.id === to) ?? bare,
    tag: async (to: string, change: TagChange) => {
      sent.push({ to, change });
      return beds;
    },
  };
  return { sent, out, tags: new TagController(api, presenter, own) };
};

describe('fy tag', () => {
  test('changes the ferret it runs inside, or the one -s names', async () => {
    const { sent, out, tags } = rig('f1');
    await tags.change({ add: ['Garden'] }, {});
    await tags.change({ remove: ['shop'] }, { session: 'moss' });
    expect(sent).toEqual([
      { to: 'f1', change: { add: ['Garden'] } },
      { to: 'moss', change: { remove: ['shop'] } },
    ]);
    expect(out[0]).toContain('garden, shop');
  });

  test('outside a ferret and without -s it asks which, and sends nothing', async () => {
    const { sent, tags } = rig();
    await expect(tags.change({ add: ['garden'] }, {})).rejects.toThrow('name the ferret with -s');
    expect(sent).toEqual([]);
  });

  test('ls says one ferret’s tags inside a ferret, and every tag with its ferrets outside one', async () => {
    const inside = rig('f3');
    await inside.tags.list({});
    expect(inside.out[0]).toContain('no tags');
    const outside = rig();
    await outside.tags.list({ json: true });
    expect(JSON.parse(outside.out[0] ?? '')).toMatchObject([{ tag: 'garden' }, { tag: 'shop' }]);
    const none = rig(undefined, [bare]);
    await none.tags.list({});
    expect(none.out).toEqual(['no tags']);
  });

  test('ps --tag keeps the ferrets that carry it, and says when none does', () => {
    expect(
      selectSessions([beds, till, bare], { tag: 'garden', all: true }).sessions.map(each => String(each.id)),
    ).toEqual(['f1']);
    expect(selectSessions([beds, till, bare], { tag: 'attic', all: true }).emptyMessage).toBe(
      'no ferrets with the tag "attic"',
    );
  });
});
