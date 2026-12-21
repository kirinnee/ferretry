/**
 * The compact row (owner, 5.0 preview: "vertical usage of a lot of these are too much"). Three rules:
 *   1. ONE line per ferret by default: the status mark, the title and its marks are one flex line, no detail line.
 *   2. The folder is a short suffix only when it differs from the group's project; never when equal.
 *   3. Usage is a chip only from QUOTA_CHIP_FROM_PERCENT; the row asks for that through the mark slot.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { WithSlotPanels } from '@ferretry/app/testing';
import { FERRET_LIST_ROW_MARK_SLOT, type FerretSummary } from '../../../../contract/index.ts';
import { FerretRow } from '../../../../app/features/list/ferret-row.tsx';
import { folderSuffix, QUOTA_CHIP_FROM_PERCENT } from '../../../../app/features/list/list-model.ts';
import { type Mounted, mount, must } from '../support/dom.ts';
import { summary } from './support.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const draw = async (
  ferret: FerretSummary,
  groupPath?: string,
  panel?: (props: unknown) => string,
): Promise<Element> => {
  const row = (
    <ul>
      <FerretRow active={false} daemon="alpha" ferret={ferret} {...(groupPath === undefined ? {} : { groupPath })} />
    </ul>
  );
  mounted = await mount(
    panel === undefined ? (
      row
    ) : (
      <WithSlotPanels
        slots={{
          [FERRET_LIST_ROW_MARK_SLOT]: [{ plugin: 'usage', id: 'quota', view: props => <b>{panel(props)}</b> }],
        }}
      >
        {row}
      </WithSlotPanels>
    ),
  );
  return must(mounted.container.querySelector(`[data-sbar-session="${ferret.id}"]`), 'the row');
};

describe('rule 2: the folder suffix', () => {
  const at = (folder: string) => summary('f', { folder });
  it('is nothing when the ferret runs in the group’s own folder (a trailing slash is the same folder)', () => {
    expect(folderSuffix(at('/home/kirin/Workspace/atomi/nitroso'), '/home/kirin/Workspace/atomi/nitroso')).toBeNull();
    expect(folderSuffix(at('/home/kirin/Workspace/atomi/nitroso/'), '/home/kirin/Workspace/atomi/nitroso')).toBeNull();
  });
  it('is the folder’s own name for a worktree inside the group (a name, not a path: the line is narrow)', () => {
    expect(
      folderSuffix(at('/home/kirin/Workspace/atomi/nitroso/.worktrees/fix-a'), '/home/kirin/Workspace/atomi/nitroso'),
    ).toBe('fix-a');
  });
  it('is the folder’s own name for a folder outside the group, and never matches a sibling that only shares a prefix', () => {
    expect(folderSuffix(at('/home/kirin/Workspace/atomi/nitroso-2'), '/home/kirin/Workspace/atomi/nitroso')).toBe(
      'nitroso-2',
    );
  });
  it('is the folder’s own name for a row outside any group (Pinned, Needs you)', () => {
    expect(folderSuffix(at('/home/kirin/Workspace/atomi/nitroso'))).toBe('nitroso');
  });

  it('a row draws the suffix only when it differs', async () => {
    const same = await draw(summary('a', { folder: '/work/nitroso' }), '/work/nitroso');
    expect(same.querySelector('[data-sbar-dir]')).toBeNull();
    await mounted?.unmount();
    const tree = await draw(summary('b', { folder: '/work/nitroso/.worktrees/x' }), '/work/nitroso');
    expect(tree.querySelector('[data-sbar-dir]')?.textContent).toBe('x');
  });
});

describe('rule 1: one line', () => {
  it('the dot, the title, the suffix and the marks are all in the one title line; the detail line is empty by default', async () => {
    const row = await draw(summary('a', { folder: '/work/nitroso/.worktrees/x', title: 'T' }), '/work/nitroso');
    const line = must(row.querySelector('.fy-sbar__title'), 'the title line');
    expect(line.querySelector('.fy-sbar__name')?.textContent).toBe('T');
    expect(line.querySelector('[data-sbar-dir]')).not.toBeNull();
    expect(row.querySelector('[data-sbar-detail]')).toBeNull();
  });

  it('a question it waits on is an icon on the title line (words on hover), never a second line', async () => {
    mounted = await mount(
      <ul>
        <FerretRow
          active={false}
          daemon="alpha"
          ferret={summary('a', { title: 'T' })}
          needsYou={{ count: 1, latestAt: '2026-01-01T00:00:00.000Z', ask: 'Which branch?' }}
        />
      </ul>,
    );
    const mark = must(mounted.container.querySelector('.fy-sbar__title [data-sbar-ask]'), 'the question icon');
    expect(mark.getAttribute('title')).toBe('Which branch?');
    expect(mounted.container.textContent).not.toContain('Which branch?');
  });

  it('the stylesheet gives the row no second grid line: block padding is one token step and the mark sits inline', () => {
    const css = readFileSync(new URL('../../../../app/features/list/ferret-list.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.fy-sbar__session \{[^}]*padding: var\(--gap-xs\) max\(/u);
    expect(css).toMatch(/\.fy-sbar__marks \{[^}]*margin-left: auto/u);
    expect(css).not.toMatch(/\.fy-sbar__marks \{[^}]*grid-column: 2/u);
  });
});

describe('the sub-ferret count on the chevron', () => {
  const withKids = async (count: number): Promise<Element> => {
    mounted = await mount(
      <ul>
        <FerretRow
          active={false}
          branch={{ count, open: false, toggle: () => undefined }}
          daemon="alpha"
          ferret={summary('a', { title: 'T' })}
        >
          {undefined}
        </FerretRow>
      </ul>,
    );
    return must(mounted.container.querySelector('[data-sbar-branch-toggle]'), 'the chevron');
  };
  it('reads the count as it is up to 99, and the slot keeps its usual width', async () => {
    const chevron = await withKids(99);
    expect(chevron.textContent).toBe('99');
    expect(chevron.hasAttribute('data-sbar-wide')).toBe(false);
  });
  it('reads "99+" from 100, with the full count in its accessible name and a slot that grows to the rendered width', async () => {
    const chevron = await withKids(100);
    expect(chevron.textContent).toBe('99+');
    expect(chevron.getAttribute('aria-label')).toContain('100 sub-ferrets');
    expect(chevron.hasAttribute('data-sbar-wide')).toBe(true);
  });
});

describe('rule 3: usage only when it matters', () => {
  it('the row asks the mark slot to draw from 50 percent, and the ring of states is the Usage plugin’s', async () => {
    const asked: unknown[] = [];
    await draw(summary('a', { runtime: 'claude-main', login: 'main' }), '/x', props => {
      asked.push(props);
      return 'chip';
    });
    expect(QUOTA_CHIP_FROM_PERCENT).toBe(50);
    expect(asked[0]).toMatchObject({ ferret: 'a', runtime: 'claude-main', login: 'main', minPercent: 50 });
  });
});
