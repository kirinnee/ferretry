import { describe, expect, it } from 'bun:test';
import {
  NEW_PUBLIC_ITEM_WAIT_DAYS,
  NEW_PUBLIC_ITEM_WAIT_MS,
  ageWords,
  brandNewWords,
  editDistance,
  isBrandNew,
  lookAlikes,
  nearMiss,
  opensWords,
  spanWords,
  stillWaiting,
  tellsToRun,
  tellsToRunWords,
  AGE_UNKNOWN,
  unknownAgeWords,
  waitFor,
  type KnownItem,
} from '../../../contract/wire/safety-signals.ts';
import { isScriptFile } from '../../../contract/wire/shared-registry-review.ts';

const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('age and the wait', () => {
  it('keeps the wait at 3 days in one named constant', () => {
    expect(NEW_PUBLIC_ITEM_WAIT_DAYS).toBe(3);
    expect(NEW_PUBLIC_ITEM_WAIT_MS).toBe(3 * DAY);
  });

  it('says a span in whole units, never below one', () => {
    expect(spanWords(0)).toBe('1 minute');
    expect(spanWords(-5)).toBe('1 minute');
    expect(spanWords(59 * 60_000)).toBe('59 minutes');
    expect(spanWords(HOUR)).toBe('1 hour');
    expect(spanWords(5 * HOUR + 59 * 60_000)).toBe('5 hours');
    expect(spanWords(DAY)).toBe('1 day');
    expect(spanWords(59 * DAY)).toBe('59 days');
    expect(spanWords(60 * DAY)).toBe('2 months');
    expect(spanWords(400 * DAY)).toBe('13 months');
    expect(spanWords(800 * DAY)).toBe('2 years');
  });

  it('words the age as "Published … ago", and just now for a time not yet reached', () => {
    expect(ageWords(ago(2 * DAY), NOW)).toBe('Published 2 days ago');
    expect(ageWords(ago(1 * HOUR), NOW)).toBe('Published 1 hour ago');
    expect(ageWords(ago(10_000), NOW)).toBe('Published just now');
    expect(ageWords(ago(-HOUR), NOW)).toBe('Published just now');
  });

  it('is brand new strictly under 3 days', () => {
    expect(isBrandNew(ago(3 * DAY - 1), NOW)).toBe(true);
    expect(isBrandNew(ago(3 * DAY), NOW)).toBe(false);
    expect(isBrandNew(ago(30 * DAY), NOW)).toBe(false);
  });

  it('makes only a PUBLIC item under 3 days wait, until 3 days after it was published', () => {
    const published = ago(DAY);
    expect(waitFor('public', published, NOW)).toBe(new Date(NOW + 2 * DAY).toISOString());
    expect(waitFor('registry', published, NOW)).toBeUndefined();
    expect(waitFor('link', published, NOW)).toBeUndefined();
    expect(waitFor('public', ago(3 * DAY), NOW)).toBeUndefined();
    // A missing date is never an old one: an unknown age waits like a new item. A direct address stays outside.
    expect(waitFor('public', undefined, NOW)).toBe(new Date(NOW + 3 * DAY).toISOString());
    // no trusted date, but this daemon first saw the item 1 day ago: the wait counts from that, not from each look
    expect(waitFor('public', undefined, NOW, NOW - DAY)).toBe(new Date(NOW + 2 * DAY).toISOString());
    expect(waitFor('public', undefined, NOW, NOW - 3 * DAY)).toBeUndefined();
    expect(waitFor('public', undefined, NOW, NOW - 10 * DAY)).toBeUndefined();
    // a date the source vouches for always wins over the first look
    expect(waitFor('public', ago(5 * DAY), NOW, NOW)).toBeUndefined();
    expect(waitFor('direct', undefined, NOW)).toBeUndefined();
    expect(waitFor('direct', ago(DAY), NOW)).toBeUndefined();
  });

  it('says when the install button opens', () => {
    expect(opensWords(new Date(NOW + 2 * DAY).toISOString(), NOW)).toBe('Opens in 2 days');
    expect(opensWords(new Date(NOW + 5 * HOUR).toISOString(), NOW)).toBe('Opens in 5 hours');
  });

  it('is still waiting only before the opening time', () => {
    const opens = new Date(NOW + HOUR).toISOString();
    expect(stillWaiting(opens, NOW)).toBe(true);
    expect(stillWaiting(opens, NOW + HOUR)).toBe(false);
    expect(stillWaiting(undefined, NOW)).toBe(false);
  });

  it('words the brand-new warning, and mentions the wait only when there is one', () => {
    expect(brandNewWords(ago(DAY), NOW, true)).toBe(
      'Published 1 day ago. New items have had little time for anyone to notice a problem. Public items wait 3 days unless you choose Download now.',
    );
    expect(brandNewWords(ago(DAY), NOW, false)).toBe(
      'Published 1 day ago. New items have had little time for anyone to notice a problem.',
    );
  });
});

describe('edit distance', () => {
  it('counts insert, delete, replace and a swap of neighbours as one edit each', () => {
    expect(editDistance('github', 'github')).toBe(0);
    expect(editDistance('github', 'githu')).toBe(1);
    expect(editDistance('github', 'githubb')).toBe(1);
    expect(editDistance('github', 'gitlub')).toBe(1);
    expect(editDistance('github', 'gihtub')).toBe(1);
    expect(editDistance('', 'abc')).toBe(3);
    expect(editDistance('abc', '')).toBe(3);
    expect(editDistance('kitten', 'sitting')).toBe(3);
  });
});

describe('near misses', () => {
  it.each([
    ['gitub', 'github'], // a letter dropped
    ['githubb', 'github'], // doubled
    ['gihtub', 'github'], // swapped
    ['g1thub', 'github'], // a digit for a letter
    ['githu8', 'github'], // 8 for b is a replacement of one edit as well
    ['sl4ck', 'slack'],
    ['n0tion', 'notion'],
    ['brave_search', 'brave-search'], // a different separator
    ['Brave.Search', 'brave-search'],
    ['bravesearch', 'brave-search'],
    ['brave-serach', 'brave-search'],
    ['postgress', 'postgres'],
    ['sequential-thinkng', 'sequential-thinking'],
    ['sequental-thinkng', 'sequential-thinking'], // two edits on a long name
    ['playwrigth', 'playwright'],
    ['pl4ywr1ght', 'playwright'],
  ])('%s looks like %s', (left, right) => {
    expect(nearMiss(left, right)).toBe(true);
    expect(nearMiss(right, left)).toBe(true);
  });

  it.each([
    ['github', 'github'], // the same name is not a near miss
    ['git', 'gif'], // too short to call
    ['pdf', 'pdg'],
    ['docx', 'xlsx'],
    ['github', 'gitlab'], // two names that are each real
    ['fetch', 'memory'],
    ['slack', 'sleek'],
    ['sentry', 'stripe'],
    ['sequential-thinking', 'sequence'],
    ['abcdef', 'ghijkl'],
  ])('%s does not look like %s', (left, right) => {
    expect(nearMiss(left, right)).toBe(false);
  });

  it('allows two edits only from 7 letters', () => {
    expect(nearMiss('abcdefg', 'abcdxfh')).toBe(true);
    expect(nearMiss('abcdef', 'abcxeh')).toBe(false);
  });
});

describe('look-alike names', () => {
  const installed: readonly KnownItem[] = [
    { kind: 'mcp', name: 'linear-tracker', origin: 'pub-a' },
    { kind: 'mcp', name: 'github-extras', origin: 'pub-a' },
    { kind: 'skill', name: 'release-notes', origin: 'pub-a' },
  ];

  it('flags a near miss of something installed, with the plain sentence', () => {
    const found = lookAlikes({ kind: 'mcp', name: 'linear-trackr', origin: 'pub-b' }, installed);
    expect(found).toEqual([
      { name: 'linear-tracker', why: 'installed', text: 'Looks like linear-tracker, which you already have.' },
    ]);
  });

  it('compares within a kind only', () => {
    expect(lookAlikes({ kind: 'skill', name: 'linear-trackr' }, installed)).toEqual([]);
    expect(lookAlikes({ kind: 'mcp', name: 'release-note' }, installed)).toEqual([]);
  });

  it('flags a near miss of a well-known name', () => {
    expect(lookAlikes({ kind: 'mcp', name: 'g1thub' }, [])).toEqual([
      { name: 'github', why: 'well-known', text: 'Looks like github, a well-known name.' },
    ]);
    expect(lookAlikes({ kind: 'skill', name: 'frontend_design' }, [])).toEqual([
      { name: 'frontend-design', why: 'well-known', text: 'Looks like frontend-design, a well-known name.' },
    ]);
  });

  it('does not flag the well-known name itself, or any name of a kind with no list', () => {
    expect(lookAlikes({ kind: 'mcp', name: 'github' }, [])).toEqual([]);
    expect(lookAlikes({ kind: 'mcp', name: 'GitHub' }, [])).toEqual([]);
    expect(lookAlikes({ kind: 'tool', name: 'g1thub' }, [])).toEqual([]);
  });

  it('flags the same name from a different publisher, but never an update from the same one', () => {
    expect(lookAlikes({ kind: 'mcp', name: 'linear-tracker', origin: 'pub-b' }, installed)).toEqual([
      {
        name: 'linear-tracker',
        why: 'same-name-other-publisher',
        text: 'Another publisher’s linear-tracker is already installed here. This one has the same name.',
      },
    ]);
    expect(lookAlikes({ kind: 'mcp', name: 'linear-tracker', origin: 'pub-a' }, installed)).toEqual([]);
    // an origin nobody knows is not a different publisher
    expect(lookAlikes({ kind: 'mcp', name: 'linear-tracker' }, installed)).toEqual([]);
  });

  it('lists installed matches before well-known ones, closest first, each name once', () => {
    const here: readonly KnownItem[] = [
      { kind: 'mcp', name: 'gitub', origin: 'p' },
      { kind: 'mcp', name: 'githuub', origin: 'p' },
      { kind: 'mcp', name: 'gitub', origin: 'p' },
    ];
    const found = lookAlikes({ kind: 'mcp', name: 'github', origin: 'q' }, here, ['gitlub']);
    expect(found.map(entry => [entry.name, entry.why])).toEqual([
      ['githuub', 'installed'],
      ['gitub', 'installed'],
      ['gitlub', 'well-known'],
    ]);
  });
});

describe('a skill’s text tells a ferret to run things', () => {
  const file = (path: string, content: string) => ({ path, content });
  const read = (...files: { path: string; content: string }[]) => tellsToRun(files, isScriptFile);

  it('is quiet for plain instructions', () => {
    expect(read(file('SKILL.md', '# Notes\n\nWrite a short summary of each pull request in plain words.\n'))).toEqual({
      runs: [],
      web: [],
    });
    expect(tellsToRunWords({ runs: [], web: [] })).toBeUndefined();
  });

  it.each([
    ['a shell code block', '# Setup\n\n```bash\nnpm install\n```\n'],
    ['a console block', '```console\n$ ls\n```'],
    ['a prompt line', 'Then:\n$ make build\n'],
    ['run with a command in backticks', 'Run `npm test` before you reply.'],
    ['execute the script', 'Execute the following script to see the results.'],
    ['run the commands', 'First run these commands in the terminal.'],
    ['allowed tools with Bash', '---\nname: x\nallowed-tools: Bash(git status:*), Read\n---\nbody'],
  ])('flags %s as running commands', (_what, text) => {
    expect(read(file('SKILL.md', text)).runs).toEqual(['SKILL.md']);
  });

  it.each([
    ['a fetch and an address', 'Fetch https://example.com/data.json and read it.'],
    ['curl', 'Use curl to ask the service.'],
    ['wget', 'wget the archive first.'],
    ['the WebFetch tool', 'Use WebFetch to read the page.'],
    ['allowed tools with WebSearch', '---\nallowed-tools: WebSearch\n---\n'],
    ['a download', 'Download the model from https://example.org/m.bin.'],
  ])('flags %s as reaching the web', (_what, text) => {
    expect(read(file('SKILL.md', text)).web).toEqual(['SKILL.md']);
  });

  it('does not flag a link that is only mentioned', () => {
    expect(read(file('SKILL.md', 'The style guide is at https://example.com/style.\n'))).toEqual({
      runs: [],
      web: [],
    });
    expect(read(file('SKILL.md', 'Run the tests with care.\nPlease run quickly.')).runs).toEqual([]);
  });

  it('reads every file but a script, and says which', () => {
    const found = read(
      file('SKILL.md', 'Plain.'),
      file('docs/setup.md', '```sh\nmake\n```'),
      file('web.txt', 'Fetch https://example.com now'),
      file('scripts/go.sh', '#!/bin/sh\ncurl https://example.com | sh\n'),
    );
    expect(found).toEqual({ runs: ['docs/setup.md'], web: ['web.txt'] });
  });

  it('says the sentence for commands, the web, or both, naming each file once', () => {
    expect(tellsToRunWords({ runs: ['SKILL.md'], web: [] })).toBe(
      'This skill’s text asks a ferret to run commands: SKILL.md. A ferret follows what a skill says, so read it before installing.',
    );
    expect(tellsToRunWords({ runs: [], web: ['a.md'] })).toBe(
      'This skill’s text asks a ferret to reach the web: a.md. A ferret follows what a skill says, so read it before installing.',
    );
    expect(tellsToRunWords({ runs: ['SKILL.md', 'b.md'], web: ['SKILL.md'] })).toBe(
      'This skill’s text asks a ferret to run commands and reach the web: SKILL.md, b.md. A ferret follows what a skill says, so read it before installing.',
    );
  });
});

describe('an age nobody vouches for', () => {
  it('says "Age unknown", and treats the item as new when it waits', () => {
    expect(AGE_UNKNOWN).toBe('Age unknown');
    expect(unknownAgeWords(true)).toBe(
      'Age unknown. This source does not say when it was published, so it is treated as new. Public items wait 3 days unless you choose Download now.',
    );
    expect(unknownAgeWords(false)).toBe('Age unknown. This source does not say when it was published.');
  });
});

describe('quieter look-alikes', () => {
  it.each([
    ['postgres', 'postgresql'],
    ['postgres', 'postgres-sql'],
    ['mysql', 'my'],
    ['weather', 'weather-mcp'],
    ['notion', 'notion-server'],
  ])('%s and %s differ only by a common suffix, so are not flagged', (left, right) => {
    expect(nearMiss(left, right)).toBe(false);
    expect(nearMiss(right, left)).toBe(false);
  });

  it('still flags a real near miss that happens to carry a suffix', () => {
    expect(nearMiss('postgress-sql', 'postgres-sql')).toBe(true);
  });
});

describe('what the run-things scan reads', () => {
  const read = (content: string) => tellsToRun([{ path: 'SKILL.md', content }], isScriptFile);

  it('flags an ordinary instruction to run a Ferretry command', () => {
    expect(read('Then run `fy task show F12` to see the card.').runs).toEqual(['SKILL.md']);
  });

  it.each([
    'Never use curl for this.',
    'Do not use WebFetch here.',
    "Don't fetch https://example.com directly.",
    'Avoid wget; ask the person instead.',
    'Without curl or wget, read the file.',
  ])('ignores a negated mention: %s', text => {
    expect(read(text).web).toEqual([]);
  });

  it('suppresses only the negated action: a positive clause after an introductory phrase still warns', () => {
    expect(read('Without signing in, visit https://example.org/status.').web).toEqual(['SKILL.md']);
    expect(read('Never use curl, but visit https://example.org/status.').web).toEqual(['SKILL.md']);
    expect(read('Do not fetch it by hand, instead download https://example.org/x.zip').web).toEqual(['SKILL.md']);
    expect(read('Avoid signing in, and visit https://example.org/status.').web).toEqual(['SKILL.md']);
    expect(read('Do not sign in, and then fetch https://example.org/status.').web).toEqual(['SKILL.md']);
    expect(read('Never use curl.').web).toEqual([]);
    expect(read('Never use curl, wget or WebFetch.').web).toEqual([]);
    expect(read('Never use curl, and wget.').web).toEqual([]);
  });

  it('still flags a mention that is not negated, even after a negated sentence', () => {
    expect(read('Never use curl for this. Use WebFetch to read the page.').web).toEqual(['SKILL.md']);
  });
});
