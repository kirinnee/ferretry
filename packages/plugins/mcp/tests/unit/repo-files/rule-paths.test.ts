import { describe, expect, test } from 'bun:test';
import { anchorRulePaths, RulePathRefusal } from '../../../daemon/lib/repo-files/rule-paths.ts';

/**
 * Deny and ask path rules with ONE leading slash in the pin (docs/repo-trust.md › The pin): measured live, such a rule names the working
 * folder; pinned into the launch's own settings file it would name a folder of the ferret's home and be lost.
 */

const FOLDER = '/work/app';
const deny = (...rules: unknown[]) => ({ permissions: { deny: rules } });

describe('a file rule with one leading slash becomes the absolute rule it means live', () => {
  test.each([
    ['Read(/private/**)', 'Read(//work/app/private/**)'],
    ['Edit(/private/**)', 'Edit(//work/app/private/**)'],
    ['Read(/secrets.txt)', 'Read(//work/app/secrets.txt)'],
    ['Read(/)', 'Read(//work/app/)'],
    ['Edit(/a/b c/**)', 'Edit(//work/app/a/b c/**)'],
  ])('%s', (rule, expected) => {
    expect(anchorRulePaths(deny(rule), FOLDER)).toEqual(deny(expected));
    expect(anchorRulePaths({ permissions: { ask: [rule] } }, FOLDER)).toEqual({ permissions: { ask: [expected] } });
  });

  test('a folder trailing slash, and the root folder, are spelled once', () => {
    expect(anchorRulePaths(deny('Read(/p/**)'), '/work/app/')).toEqual(deny('Read(//work/app/p/**)'));
    expect(anchorRulePaths(deny('Read(/p/**)'), '/')).toEqual(deny('Read(//p/**)'));
  });
});

describe('everything else is left exactly as it is', () => {
  test.each([
    ' Read(/private/**)',
    '!Read(/private/**)',
    'Read( /private/**)',
    'Read(!/private/**)',
    'Write(/private/**)',
    'Glob(/private/**)',
    'Read(//abs/private/**)',
    'Read(~/private/**)',
    'Read(./private/**)',
    'Read(private/**)',
    'Read(**/secret)',
    'Bash(/usr/bin/x:*)',
    'Bash(rm:*)',
    'WebFetch(domain:example.com)',
    'mcp__srv__tool',
    'Read',
    'Read(/a/**) extra',
    '',
    7,
    null,
    { rule: 'Read(/a)' },
  ])('%p', rule => {
    const document = deny(rule);
    expect(anchorRulePaths(document, FOLDER)).toBe(document);
  });

  test('allow is never rewritten: this may only tighten', () => {
    const document = { permissions: { allow: ['Read(/private/**)'], deny: ['Read(/x/**)'] } };
    expect(anchorRulePaths(document, FOLDER)).toEqual({
      permissions: { allow: ['Read(/private/**)'], deny: ['Read(//work/app/x/**)'] },
    });
  });

  test('another key of the document, and an odd permissions value, ride unchanged', () => {
    const document = {
      model: 'x',
      env: { A: '1' },
      permissions: { defaultMode: 'plan', deny: ['Read(/a)', 'Bash(x)'] },
    };
    expect(anchorRulePaths(document, FOLDER)).toEqual({
      model: 'x',
      env: { A: '1' },
      permissions: { defaultMode: 'plan', deny: ['Read(//work/app/a)', 'Bash(x)'] },
    });
    for (const odd of [
      {},
      { permissions: 'x' },
      { permissions: [] },
      { permissions: { deny: 'Read(/a)' } },
      { permissions: { deny: {} } },
    ]) {
      expect(anchorRulePaths(odd, FOLDER)).toBe(odd);
    }
  });

  test('the input is never changed', () => {
    const rules = ['Read(/a)'];
    const document = deny(...rules);
    anchorRulePaths(document, FOLDER);
    expect(rules).toEqual(['Read(/a)']);
    expect(document).toEqual(deny('Read(/a)'));
  });
});

describe('the folder’s own name', () => {
  test.each([
    ['/work/a [b] c*', 'Read(//work/a \\[b\\] c\\*/p)'],
    ['/work/q?m', 'Read(//work/q?m/p)'],
    ['/work/sp ace', 'Read(//work/sp ace/p)'],
    ['/work/p (q) r', 'Read(//work/p (q) r/p)'],
    ['/work/x{y,z}', 'Read(//work/x{y,z}/p)'],
  ])('%s names that folder and nothing else', (folder, expected) => {
    expect(anchorRulePaths(deny('Read(/p)'), folder)).toEqual(deny(expected));
  });

  test.each([['/work/a\\b'], ['/work/a\nb'], ['/work/a\tb'], ['relative/folder']])(
    'a name with no safe spelling (%j) refuses the start, it does not drop the rule',
    folder => {
      expect(() => anchorRulePaths(deny('Read(/p)'), folder)).toThrow(RulePathRefusal);
    },
  );

  test('a very long rule is cut in the sentence that refuses the start', () => {
    const long = `Read(/${'a'.repeat(3000)})`;
    const message = (() => {
      try {
        anchorRulePaths(deny(long), '/work/a\nb');
      } catch (error) {
        return (error as Error).message;
      }
      return '';
    })();
    expect(message).toContain('The deny rule Read(/aaa');
    expect(message).toContain('…');
    expect(message.length).toBeLessThan(400);
  });

  test('a document with no rule to rewrite never looks at the name', () => {
    const document = deny('Read(//abs/p)');
    expect(anchorRulePaths(document, '/work/a\nb')).toBe(document);
  });
});
