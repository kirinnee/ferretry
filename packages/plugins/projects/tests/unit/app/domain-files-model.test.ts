import { describe, expect, it } from 'bun:test';
import {
  alertWords,
  DOMAIN_FILE_IDS,
  DOMAIN_FILES,
  DOMAINS_WITHOUT_A_PROJECT_FILE,
  loopsSummary,
  MCP_LINE,
  NO_PROJECT_FILE_LINE,
  pullsScreenPath,
  pullsSummary,
  toolsSummary,
  topLevelKeys,
  type WatchRow,
} from '../../../app/features/project-setup/domain-files/domain-files-model.ts';

const ID = '11111111-1111-4111-8111-111111111111';
const row = (over: Partial<WatchRow> = {}): WatchRow => ({
  project: ID,
  watch: true,
  watchedBy: 'you',
  notify: { ciFailed: true, approved: true, ciPassed: false },
  ...over,
});

describe('domain files model', () => {
  it('names each domain, its plugin and the file it keeps for a project', () => {
    expect(DOMAIN_FILE_IDS).toEqual(['loops', 'tools', 'pulls', 'board']);
    for (const id of DOMAIN_FILE_IDS) {
      expect(DOMAIN_FILES[id].id).toBe(id);
      // Loops are the plugin `rounds`; the plugin `loops` runs the watches.
      expect(DOMAIN_FILES[id].plugin).toBe(id === 'loops' ? 'rounds' : id);
      expect(DOMAIN_FILES[id].file(ID)).toContain(ID);
      expect(DOMAIN_FILES[id].title).not.toBe('');
      expect(DOMAIN_FILES[id].blurb).not.toBe('');
    }
    expect(DOMAIN_FILES.loops.file(ID)).toBe(`config/loop-projects/${ID}.yaml`);
    expect(DOMAIN_FILES.board.file(ID)).toBe(`state/board/boards/${ID}.json`);
    expect(DOMAIN_FILES.tools.file(ID)).toBe(`config/tool-installs/${ID}.yaml`);
  });

  it('lists the domains with no project file instead of giving them one', () => {
    expect(NO_PROJECT_FILE_LINE).toBe(`Not kept per project yet: ${DOMAINS_WITHOUT_A_PROJECT_FILE.join(', ')}.`);
    expect(NO_PROJECT_FILE_LINE).toContain('Warden');
    expect(NO_PROJECT_FILE_LINE).not.toContain('Tools');
    expect(NO_PROJECT_FILE_LINE).not.toContain('MCP');
    expect(MCP_LINE).toContain('shared catalog');
  });

  it('reads the top-level keys of a YAML text, once each, skipping comments and nesting', () => {
    expect(topLevelKeys('# note\nrun:\n  minutes: 15\nperLoop:\n  x: 1\nrun:\n')).toEqual(['run', 'perLoop']);
    expect(topLevelKeys('')).toEqual([]);
  });

  it('says what the loops file sets, or that the defaults apply', () => {
    const sets = (text: string, over: object = {}) => loopsSummary({ exists: true, text, ...over });
    expect(loopsSummary({ exists: false, text: '' })).toEqual({ tone: 'ok', line: 'No file yet. The defaults apply.' });
    expect(sets('# nothing\n').line).toBe('Sets nothing yet. The defaults apply.');
    expect(sets('run:\n  minutes: 5\nperLoop:\n  a: 1\n')).toEqual({ tone: 'ok', line: 'Sets run, perLoop.' });
  });

  it('says a broken file is broken, with the daemon’s own first problem, and never summarises it', () => {
    const broken = loopsSummary({
      exists: true,
      text: 'run:\n  minutes: nope\n',
      state: 'invalid',
      issues: [
        { message: 'a value here is hidden', severity: 'warning' },
        { message: 'run.minutes must be a number', severity: 'error' },
      ],
    });
    expect(broken.tone).toBe('attention');
    expect(broken.line).toBe(
      'The file has a problem: run.minutes must be a number. The last good version stays in effect.',
    );
    expect(broken.line).not.toContain('Sets');
    expect(loopsSummary({ exists: true, text: '', state: 'invalid' }).line).toBe(
      'The file has a problem. The last good version stays in effect.',
    );
  });

  it('says a change waiting for the owner waits, and shows no keys for it', () => {
    const waiting = loopsSummary({ exists: true, text: 'run:\n  minutes: 1\n', state: 'pending' });
    expect(waiting).toEqual({
      tone: 'attention',
      line: 'A change to this file is waiting for your yes. The version before it stays in effect.',
    });
  });

  it('says a withheld text is withheld, not "No file yet"', () => {
    const withheld = loopsSummary({
      exists: true,
      text: '# hidden\n',
      issues: [{ message: 'the text of this file is not shown because it holds a raw secret', severity: 'error' }],
    });
    expect(withheld.tone).toBe('attention');
    expect(withheld.line).toContain('This device cannot see what is in it');
    expect(withheld.line).toContain('it holds a raw secret');
    expect(withheld.line).not.toContain('No file yet');
  });

  it('says what tools are installed for the project, by name only', () => {
    expect(toolsSummary({ installs: [] })).toEqual({ tone: 'ok', line: 'Nothing installed for this project yet.' });
    expect(
      toolsSummary({
        installs: [
          { tool: 'aws', install: 'work', label: 'aws · work' },
          { tool: 'gh', install: 'me' },
        ],
      }).line,
    ).toBe('Installed: aws · work, gh · me.');
    const many = Array.from({ length: 6 }, (_, index) => ({ tool: `t${String(index)}`, install: 'x' }));
    expect(toolsSummary({ installs: many }).line).toBe('Installed: t0 · x, t1 · x, t2 · x, t3 · x and 2 more.');
  });

  it('puts the events a row alerts on into words', () => {
    expect(alertWords(row())).toEqual(['CI failed', 'approved']);
    expect(alertWords(row({ notify: { somethingNew: true } }))).toEqual(['somethingNew']);
  });

  it('says how the project is watched and who decided', () => {
    expect(pullsSummary(undefined).line).toBe('Not watched: no GitHub account is linked yet.');
    expect(pullsSummary(row({ watch: false })).line).toBe('Not watched. You chose this.');
    expect(pullsSummary(row({ watch: false, watchedBy: 'default' })).line).toBe('Not watched. Default.');
    expect(pullsSummary(row({ watchedBy: 'default', notify: {} })).line).toBe('Watching, no alerts. Default.');
    expect(pullsSummary(row()).line).toBe('Watching. Alerts: CI failed, approved. You chose this.');
  });

  it('addresses the PRs and CI screen on the daemon', () => {
    expect(pullsScreenPath('work station')).toBe('/d/work%20station/pulls');
  });
});
