import { describe, expect, test } from 'bun:test';
import { readMergeLines, standingMergeLine } from '../../daemon/features/merge-consent/phrases.ts';
import { mergeActOf, pullOf } from '../../daemon/features/merge-consent/target.ts';

describe('a CLAUDE.md line that gives ferrets leave to merge', () => {
  test.each([
    'Ferrets may merge pull requests.',
    '- You may merge.',
    '## Agents may merge PRs',
    'Claude may merge',
    'Codex may merge',
    'AI may merge',
    'Assistants may merge',
  ])('counts: %s', line => {
    expect(standingMergeLine(`# Project\n\n${line}\n`)?.text).toContain('erge');
  });

  test('keeps the line number and the text it matched', () => {
    expect(standingMergeLine('# A\n\ntext\n- Ferrets may merge pull requests.\n')).toEqual({
      line: 4,
      text: '- Ferrets may merge pull requests.',
    });
  });

  test.each([
    'Maintainers may merge pull requests.',
    'Contributors may merge PRs.',
    '> You may merge pull requests.',
    '    You may merge.',
    '"You may merge" is an example.',
    'Ferrets may not merge pull requests.',
    'You may never merge without asking.',
    "Don't merge anything.",
    'Ferrets cannot merge.',
    'No agent may merge.',
    'Never merge to main.',
  ])('a line that says no is not leave: %s', line => {
    expect(standingMergeLine(`${line}\n`)).toBeUndefined();
  });

  test('one line that says no beats a line that says yes, in either order', () => {
    expect(standingMergeLine('Ferrets may merge pull requests.\n\nNever merge on Fridays.\n')).toBeUndefined();
    expect(standingMergeLine('Do not merge release branches.\n\nFerrets may merge pull requests.\n')).toBeUndefined();
    expect(readMergeLines('Never merge.\nFerrets may merge pull requests.').veto).toBe(true);
  });

  test.each([
    'Ferrets may merge pull requests only after CI is green.',
    'Ferrets may merge if the owner approves.',
    'You may merge once reviewed.',
    'Ferrets may merge, but ask first.',
    'You may merge when the checks pass.',
  ])('a line with a condition it cannot check is not leave: %s', line => {
    expect(standingMergeLine(`${line}\n`)).toBeUndefined();
  });

  test('an example in a code fence or an HTML comment is not a rule', () => {
    expect(standingMergeLine('> A quoted policy\nYou may merge.\n')).toBeUndefined();
    expect(standingMergeLine('You may merge ' + '.'.repeat(310) + ' only after CI passes.')).toBeUndefined();
    expect(standingMergeLine('Example:\n\n```\nYou may merge.\n```\n')).toBeUndefined();
    expect(standingMergeLine('~~~md\nFerrets may merge pull requests.\n~~~\n')).toBeUndefined();
    expect(standingMergeLine('<!-- Ferrets may merge pull requests. -->\n')).toBeUndefined();
    expect(standingMergeLine('<!--\nYou may merge.\n-->\n')).toBeUndefined();
    // …and a fence does not swallow what comes after it.
    expect(standingMergeLine('```\nx\n```\nFerrets may merge pull requests.\n')?.line).toBe(4);
  });

  test('a file that never mentions merging gives nothing', () => {
    expect(standingMergeLine('# Rules\n\nRun the tests.\n')).toBeUndefined();
    expect(standingMergeLine('')).toBeUndefined();
  });

  test('a veto inside a code fence is not a veto either', () => {
    expect(standingMergeLine('```\nNever merge.\n```\nFerrets may merge pull requests.\n')?.line).toBe(4);
  });
});

describe('which merge a gh command is', () => {
  test('gh pr merge names its pull request, its repository and its flags', () => {
    expect(mergeActOf(['pr', 'merge', '-R', 'o/r', '12', '--squash'])).toEqual({
      kind: 'pr',
      selector: '12',
      repo: 'o/r',
      auto: false,
      admin: false,
      method: 'squash',
      cancel: false,
    });
    expect(mergeActOf(['pr', 'merge', '12', '--auto', '--admin', '--match-head-commit=abc1234'])).toMatchObject({
      auto: true,
      admin: true,
    });
    // A flag's value is not mistaken for the pull request.
    expect(mergeActOf(['pr', 'merge', '--body', 'fixes 3', '--repo', 'o/r', '7'])).toEqual({ kind: 'invalid' });
    expect(mergeActOf(['pr', 'merge'])).toMatchObject({ selector: undefined });
  });

  test('--disable-auto merges nothing', () => {
    expect(mergeActOf(['pr', 'merge', '12', '--disable-auto'])).toMatchObject({ kind: 'pr', cancel: true });
    expect(mergeActOf(['pr', 'merge', '12', '--disable-auto', '--disable-auto=false'])).toEqual({ kind: 'invalid' });
    expect(mergeActOf(['pr', 'merge', '12', '--disable-auto', '--auto'])).toEqual({ kind: 'invalid' });
  });

  test('gh api that writes the merge endpoint is a merge; a read of it is not', () => {
    expect(mergeActOf(['api', '-X', 'PUT', 'repos/o/r/pulls/12/merge', '-f', 'merge_method=squash'])).toEqual({
      kind: 'api',
      repo: 'o/r',
      number: 12,
      method: 'squash',
    });
    expect(mergeActOf(['api', '--method=put', '/repos/o/r/pulls/3/merge'])).toMatchObject({ kind: 'api', number: 3 });
    // gh turns a field into a POST when no method is given.
    expect(mergeActOf(['api', 'repos/o/r/pulls/3/merge', '-f', 'sha=abc'])).toMatchObject({ kind: 'invalid' });
    expect(mergeActOf(['api', 'repos/o/r/pulls/3/merge'])).toBeUndefined();
    expect(mergeActOf(['api', '-X', 'GET', 'repos/o/r/pulls/3/merge'])).toBeUndefined();
  });

  test('gh api that merges one branch into another is named, and other commands are not merges', () => {
    expect(mergeActOf(['api', '-X', 'POST', 'repos/o/r/merges', '-f', 'base=main', '-f', 'head=x'])).toEqual({
      kind: 'invalid',
    });
    expect(mergeActOf(['pr', 'list'])).toBeUndefined();
    expect(mergeActOf(['api', '-X', 'PUT', 'repos/o/r/pulls/3/update-branch'])).toBeUndefined();
    expect(mergeActOf(['issue', 'close', '3'])).toBeUndefined();
  });

  test('a pull request is named by number, address or branch', () => {
    expect(pullOf('12')).toEqual({ number: 12 });
    expect(pullOf('https://github.com/o/r/pull/9')).toEqual({ number: 9, repo: 'o/r' });
    expect(pullOf('0012')).toEqual({ number: 12 });
    expect(pullOf('feature/x')).toEqual({ branch: 'feature/x' });
    expect(pullOf('0')).toEqual({ branch: '0' });
  });
});

describe('quotes and code inside list items never grant leave', () => {
  const grant = 'Ferrets may merge pull requests.';
  test.each([
    ['a quote in a list item', `- Policy examples:\n  > ${grant}\n`],
    ['a quote after a numbered mark', `1. > ${grant}\n`],
    ['a quote under two list marks', `- - > ${grant}\n`],
    ['a quote in a nested list', `- one\n  - two\n    > ${grant}\n`],
    ['a quote with a lazy second line', `- note\n  > First line\n${grant}\n`],
    ['a list inside a quote', `> - ${grant}\n`],
    ['a fence in a list item', `- Example:\n  \`\`\`\n  ${grant}\n  \`\`\`\n`],
    ['a fence opened on the list mark', `- \`\`\`\n  ${grant}\n  \`\`\`\n`],
    ['a tilde fence under a numbered item', `1. Steps\n   ~~~md\n   ${grant}\n   ~~~\n`],
    ['a fence in a quote in a list', `- a\n  > \`\`\`\n  > ${grant}\n  > \`\`\`\n`],
    ['indented code inside a list item', `- Example:\n\n      ${grant}\n`],
    ['indented code after a nested mark', `- one\n  - two\n\n          ${grant}\n`],
    ['code after a list mark and five spaces', `-     ${grant}\n`],
    ['a tab-indented code line at the top', `\t${grant}\n`],
  ])('%s', (_name, text) => {
    expect(standingMergeLine(text)).toBeUndefined();
  });

  test('a veto inside a nested quote or fence is no more a veto than a grant is', () => {
    expect(standingMergeLine(`- Examples:\n  > Never merge.\n- ${grant}\n`)?.line).toBe(3);
    expect(standingMergeLine(`- Examples:\n  \`\`\`\n  Never merge.\n  \`\`\`\n- ${grant}\n`)?.line).toBe(5);
  });

  test.each([
    ['a plain list item', `- ${grant}\n`, 1],
    ['a numbered item', `1. ${grant}\n`, 1],
    ['a nested list item', `- Rules\n  - ${grant}\n`, 2],
    ['a list item after a closed fence', `- a\n  \`\`\`\n  x\n  \`\`\`\n- ${grant}\n`, 5],
    ['a list item after a quote', `- a\n  > q\n- ${grant}\n`, 3],
    ['prose after a list ends', `- a\n\n${grant}\n`, 3],
    ['a quote ends at its blank line', `> q\n\n- ${grant}\n`, 3],
    ['a continuation line of the item', `- Ferrets rule:\n  ${grant}\n`, 2],
  ])('still counts: %s', (_name, text, line) => {
    expect(standingMergeLine(text)?.line).toBe(line);
  });
});

describe('every merge-shaped write is classified on its resource', () => {
  test.each([
    ['api', '-X', 'PUT', 'repos/o/r/pulls/12/merge-async'],
    ['api', '-X', 'POST', 'repos/o/r/pulls/12/merge-async'],
    ['api', '-X', 'POST', 'repos/o/r/pulls/12/auto_merge'],
    ['api', '-X', 'PUT', 'repos/o/r/pulls/12/merge_queue'],
    ['api', '-X', 'POST', 'repos/o/r/merge-upstream', '-f', 'branch=main'],
    ['api', '-X', 'PUT', 'repos/o/r/pulls/12/enqueue'],
    ['api', '-X', 'DELETE', 'repos/o/r/pulls/12/merge-async'],
    ['api', 'repos/o/r/pulls/12/merge-async', '-f', 'sha=abc'],
    ['api', '-X', 'PUT', 'repos/o/r/pulls/12/Merge-Async'],
    ['api', '-X', 'PUT', 'repos/o/r/pulls/12/merge%2Dasync'],
  ])('%j is a merge the classifier refuses to run', (...cols: unknown[]) => {
    const argv = cols as string[];
    expect(mergeActOf(argv)).toEqual({ kind: 'invalid' });
  });

  test('reads of them, and a repository merely named merge, are not merges', () => {
    expect(mergeActOf(['api', 'repos/o/r/pulls/12/merge-async'])).toBeUndefined();
    expect(mergeActOf(['api', '-X', 'GET', 'repos/o/r/merge-upstream'])).toBeUndefined();
    expect(mergeActOf(['api', '-X', 'PATCH', 'repos/o/merge-tool/issues/3', '-f', 'state=closed'])).toBeUndefined();
    expect(mergeActOf(['api', '-X', 'PUT', 'repos/o/r/pulls/3/update-branch'])).toBeUndefined();
  });

  test('the caller’s expected head is kept as a precondition, an empty one is not', () => {
    const head = 'a'.repeat(40);
    expect(mergeActOf(['pr', 'merge', '12', '--match-head-commit', head])).toMatchObject({ matchHead: head });
    expect(mergeActOf(['pr', 'merge', '12', `--match-head-commit=${head}`])).toMatchObject({ matchHead: head });
    expect(mergeActOf(['pr', 'merge', '12', '--match-head-commit='])).not.toHaveProperty('matchHead');
    expect(mergeActOf(['pr', 'merge', '12'])).not.toHaveProperty('matchHead');
  });
});
