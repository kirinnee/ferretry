import { describe, expect, test } from 'bun:test';
import { RingsGroup } from '@ferretry/app';
import { render } from '@ferretry/app/testing';
import {
  ComposerQuota,
  composerQuotaPercent,
  composerQuotaSpoken,
  ringFreeWords,
} from '../../../app/shell/composer-quota.tsx';

const NOW = Date.parse('2026-12-26T20:00:00.000Z');
const rings = (tree: ReturnType<typeof render>) =>
  tree.root.findAll(node => node.props['data-ring'] !== undefined && node.type === 'button');
const ringOf = (tree: ReturnType<typeof render>, key: string) =>
  rings(tree).find(node => node.props['data-ring'] === key);

describe('the composer quota: three rings', () => {
  test('words for a percent and for what a person is told', () => {
    expect(composerQuotaPercent(-3)).toBe('0%');
    expect(composerQuotaPercent(12.6)).toBe('13%');
    expect(composerQuotaSpoken(null, NOW)).toBe('Usage not available for this login.');
    expect(composerQuotaSpoken({ weeklyPercent: 40 }, NOW)).toBe(
      'Account usage: 5-hour window unknown; weekly window 40% used.',
    );
    expect(composerQuotaSpoken({ atLimit: true }, NOW)).toContain('Account is at limit');
    expect(composerQuotaSpoken({ spendUsd: 3 }, NOW)).toBe('Account usage: $3.00 this month.');
  });

  test('draws 5 h and week (context is the composer\u2019s), with amber from 70 % and red from 90 %', () => {
    const tree = render(<ComposerQuota now={NOW} quota={{ fiveHourPercent: 34, weeklyPercent: 92 }} />);
    expect(rings(tree).map(node => node.props['data-ring'])).toEqual(['5h', 'week']);
    expect(ringOf(tree, '5h')?.props['data-tone']).toBe('ok');
    expect(ringOf(tree, 'week')?.props['data-tone']).toBe('err');
    expect(
      render(<ComposerQuota now={NOW} quota={{ fiveHourPercent: 70 }} />).root.findByProps({ 'data-ring': '5h' }).props[
        'data-tone'
      ],
    ).toBe('warn');
  });

  test('the words are "5h 34%" and "1w 92%"', () => {
    const tree = render(<ComposerQuota now={NOW} quota={{ fiveHourPercent: 34, weeklyPercent: 92 }} />);
    expect(ringOf(tree, '5h')?.props['aria-label']).toBe('5h 34%');
    expect(ringOf(tree, 'week')?.props['aria-label']).toBe('1w 92%');
  });

  test('a window with no number, beside one that has, is an empty ring marked unknown, never 0', () => {
    for (const quota of [{ weeklyPercent: 40 }, { weeklyPercent: 40, fiveHourPercent: Number.NaN }]) {
      const tree = render(<ComposerQuota now={NOW} quota={quota} />);
      expect(ringOf(tree, '5h')?.props['data-unknown']).toBe('');
      expect(ringOf(tree, '5h')?.props['aria-label']).toBe('5h unknown');
      expect(ringOf(tree, 'week')?.props['aria-label']).toBe('1w 40%');
    }
  });

  test('no usage data at all: neither window is drawn, never two empty rings', () => {
    for (const quota of [null, {}, { fiveHourPercent: Number.NaN }]) {
      const tree = render(<ComposerQuota now={NOW} quota={quota} />);
      expect(rings(tree)).toEqual([]);
    }
  });

  test('a window that refilled since it was read is an empty ring that says so, and the limit it was is over', () => {
    const HOUR = 3_600_000;
    const quota = {
      fiveHourPercent: 100,
      fiveHourResetAt: NOW - HOUR,
      weeklyPercent: 40,
      weeklyResetAt: NOW + 48 * HOUR,
      atLimit: true,
      readAt: new Date(NOW - 9 * HOUR).toISOString(),
    };
    const tree = render(<ComposerQuota now={NOW} quota={quota} />);
    expect(ringOf(tree, '5h')?.props['data-unknown']).toBe('');
    expect(ringOf(tree, 'week')?.props['aria-label']).toBe('1w 40%');
    expect(JSON.stringify(tree.toJSON())).not.toContain('at limit');
    expect(composerQuotaSpoken(quota, NOW)).toMatch(
      /^Account usage: 5-hour window refilled at .+, not read since; weekly window 40% used\.$/u,
    );
    // Both refilled: still two rings, and never "no usage data", because the login was read.
    const both = render(<ComposerQuota now={NOW} quota={{ ...quota, weeklyResetAt: NOW - HOUR }} />);
    expect(rings(both)).toHaveLength(2);
    expect(JSON.stringify(both.toJSON())).not.toContain('no usage data');
  });

  test('a login that needs the person says so in the row', () => {
    const tree = render(<ComposerQuota now={NOW} quota={{ authOk: false }} />);
    expect(JSON.stringify(tree.toJSON())).toContain('login needs you');
    expect(ringOf(tree, '5h')?.props['data-unknown']).toBe('');
  });

  test('says "no usage data" once a read has answered, and nothing while the first read is open', () => {
    expect(JSON.stringify(render(<ComposerQuota now={NOW} quota={null} />).toJSON())).toContain('no usage data');
    expect(JSON.stringify(render(<ComposerQuota now={NOW} pending quota={null} />).toJSON())).not.toContain(
      'no usage data',
    );
    expect(rings(render(<ComposerQuota now={NOW} pending quota={null} />))).toHaveLength(0);
  });

  test('a login with only money keeps it in the row', () => {
    const tree = render(<ComposerQuota now={NOW} quota={{ spendUsd: 3 }} />);
    expect(JSON.stringify(tree.toJSON())).toContain('$3.00 this month');
    expect(JSON.stringify(tree.toJSON())).not.toContain('no usage data');
  });

  test('the sheet says how old the login own reading is, in the words of Logins, and nothing when unknown', () => {
    const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
    const read = (readAt?: string): string =>
      String(
        render(
          <ComposerQuota
            login="work"
            now={NOW}
            quota={{ fiveHourPercent: 3, ...(readAt === undefined ? {} : { readAt }) }}
          />,
        ).root.findByType(RingsGroup).props.note,
      );
    expect(read(hoursAgo(3))).toBe('work · Read 3 hours ago');
    expect(read(hoursAgo(50))).toContain('Read 2 days ago');
    expect(read(hoursAgo(0))).not.toContain('Read');
    expect(read(undefined)).not.toContain('Read');
  });

  test('when it is free again and how old the reading is', () => {
    expect(ringFreeWords(NOW + 130 * 60_000, NOW)).toBe('free in 2 h 10 min');
    expect(ringFreeWords(NOW + 20 * 60_000, NOW)).toBe('free in 20 min');
    expect(ringFreeWords(undefined, NOW)).toBeUndefined();
  });
});
