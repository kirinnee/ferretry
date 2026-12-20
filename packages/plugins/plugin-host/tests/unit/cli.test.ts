import { describe, expect, test } from 'bun:test';
import {
  listLines,
  parseCreated,
  parseList,
  parseLogs,
  parseReview,
  parseView,
  viewLines,
} from '../../cli/lib/render.ts';

const view = {
  id: 'standup',
  title: 'Standup',
  author: 'a person',
  describe: 'Says hello.',
  shapes: ['daemon', 'client'],
  state: 'running',
  approved: { version: '1.0.0', hash: 'a'.repeat(64), at: '2026-12-17T08:00:00.000Z' },
  pending: {
    hash: 'b'.repeat(64),
    version: '1.1.0',
    whatChanged: 'More.',
    changedBy: 'ferret-1',
    ask: 'A7',
    at: '2026-12-17T08:01:00.000Z',
  },
  error: 'it printed an error',
  osLimits: true,
  loadsCodeAtRunTime: true,
  programs: ['grafana-cli'],
  hookPoints: ['route GET /v1/standup/hello'],
  crashes: 2,
};

describe('what fy plugin prints', () => {
  test('an empty list says how to start, and a list lines up id, state, version and the one thing to know', () => {
    expect(listLines([])).toEqual(['No plugins added. `fy plugin new <id>` writes a starter folder.']);
    const lines = listLines(
      parseList({
        plugins: [
          view,
          { ...view, id: 'x', approved: undefined, pending: undefined, state: 'stopped', reason: 'not approved' },
          {
            ...view,
            id: 'late',
            approved: undefined,
            pending: { hash: 'c'.repeat(64), at: '2026-12-17T08:00:00.000Z' },
            state: 'pending-approval',
          },
        ],
      }),
    );
    expect(lines[0]).toContain('a newer version waits for your yes');
    expect(lines[1]).toContain('not approved');
    expect(lines[2]?.split(/\s+/u).slice(0, 2)).toEqual(['late', 'pending-approval']);
  });

  test('one plugin reads as sentences: who, what is approved, what waits, what went wrong, where it hooks in', () => {
    const lines = viewLines(parseView(view));
    expect(lines[0]).toBe('Standup (standup) — running');
    expect(lines).toContain('Says hello.');
    expect(lines.join('\n')).toContain('approved   1.0.0 (aaaaaaaaaaaa)');
    expect(lines.join('\n')).toContain('waiting    1.1.0 (bbbbbbbbbbbb) — answer ^A7 in your agenda');
    expect(lines.join('\n')).toContain('changed by ferret-1');
    expect(lines.join('\n')).toContain('what changed: More.');
    expect(lines.join('\n')).toContain('last error it printed an error');
    expect(lines.join('\n')).toContain('crashes    2 in the last 10 minutes');
    expect(lines.join('\n')).toContain('halves     daemon and client');
    expect(lines.join('\n')).toContain('starts     grafana-cli');
    expect(lines.join('\n')).toContain('RED FLAG   this plugin can start programs on your machine with your rights');
    expect(lines.join('\n')).toContain('os limits  asked for; recorded, not enforced in this build');
    expect(lines.join('\n')).toContain(
      'RED FLAG   this plugin can load and run code at run time that you did not review',
    );
    expect(lines.at(-1)).toBe('  route GET /v1/standup/hello');
  });

  test('a bare plugin and a refused one say only what is true', () => {
    const bare = viewLines(
      parseView({
        id: 'bare',
        shapes: [],
        state: 'pending-approval',
        reason: 'waiting for your yes',
        pending: { hash: 'd'.repeat(64), at: '2026-12-17T08:00:00.000Z', refusal: 'bad id' },
        osLimits: false,
        loadsCodeAtRunTime: false,
        programs: [],
        hookPoints: [],
        crashes: 0,
      }),
    );
    expect(bare[0]).toBe('bare (bare) — pending-approval: waiting for your yes');
    expect(bare.join('\n')).toContain('waiting    a version the daemon could not read (dddddddddddd)');
    expect(bare.join('\n')).toContain('cannot be reviewed yet: bad id');
    expect(bare.join('\n')).not.toContain('crashes');
    expect(bare.join('\n')).not.toContain('RED FLAG');
  });

  test('the other answers are parsed strictly', () => {
    expect(parseCreated({ id: 'a', folder: 'plugins/a', files: ['manifest.ts'] }).folder).toBe('plugins/a');
    expect(parseLogs({ id: 'a', lines: ['x'] }).lines).toEqual(['x']);
    expect(
      parseReview({
        id: 'a',
        hash: 'e'.repeat(64),
        hookPoints: [],
        programs: [],
        osLimits: false,
        loadsCodeAtRunTime: false,
        stat: [],
        diff: '',
      }).diff,
    ).toBe('');
    expect(() => parseLogs({ id: 'a' })).toThrow();
  });
});
