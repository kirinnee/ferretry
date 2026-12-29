/** What a ferret asks to have changed, as the kernel words it for the owner (`host/config/ferret-asks.ts`): the longest names of each kind, held to the rules of a notice and to Asks' own schema. */
import { expect, test } from 'bun:test';
import { config } from '@ferretry/kernel/host';
import { checkNoticeWords } from '../../../contract/testing/notice-words.ts';
import { RequestRaiseSchema } from '../../../contract/v2/index.ts';

type Row = Parameters<typeof config.ferretAskRequestOf>[0];
const common = {
  id: 'k'.repeat(24),
  ferret: 'mxko2u9z-c3d4b16d',
  why: 'x',
  raisedAt: '2026-12-29T18:00:00Z',
  phase: 'open',
} as const;
const list = (names: readonly string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

const plugins = (asked: readonly string[], more: readonly string[] = [], to: 'on' | 'off' = 'on'): Row => ({
  ...common,
  wish: 'plugins',
  asked: [...asked],
  ids: [...asked, ...more],
  to,
});
const settings = (...paths: string[]): Row => ({
  ...common,
  wish: 'settings',
  changes: paths.map(path => ({ path, key: ['fleet', 'memoryMax'], value: '40G' })),
  each: ['e'],
  shown: 's',
});
const words = (row: Row) => {
  const input = config.ferretAskRequestOf(row, list);
  expect(RequestRaiseSchema.parse(input).premise).toBe(input.premise);
  checkNoticeWords({ title: input.title, why: input.premise, context: input.context });
  return input;
};

test('plugins: named while the title is one line, else counted, with how many go along', () => {
  expect(words(plugins(['Loops'])).title).toBe('Turn on Loops?');
  const wide = words(plugins(['Pull requests', 'Git accounts', 'Claude Code'], ['Skills', 'Tools'], 'off'));
  expect(wide.title).toBe('Turn off 3 plugins?');
  expect(wide.premise.split('\n')).toEqual([
    'A ferret asks for it. 2 more go with it.',
    'Nothing changes until you allow it.',
  ]);
  expect(wide.context).toContain('Turns off: Pull requests, Git accounts, Claude Code, Skills and Tools.');
});

test('settings: the files by name while the title is one line, else counted; a long name alone is a settings file', () => {
  expect(words(settings('limits.yaml')).title).toBe('Change Limits for ferrets?');
  expect(words(settings('limits.yaml', 'harness-claude-code.yaml')).title).toBe('Change 2 settings files?');
  const long = `claude-code/settings/${'w'.repeat(60)}.yaml`;
  expect(words(settings(long)).title).toBe('Change a settings file?');
  expect(words(settings(long)).context).toContain(`\`${long}\``);
  const own = 'claude-code/hooks/on-stop.yaml';
  expect(words(settings(own)).title).toBe('Change a settings file?');
  expect(words(settings(own)).context).toContain(`\`${own}\``);
});
