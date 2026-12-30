import { describe, expect, it } from 'bun:test';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import type { AutoMoveSubject } from '../../daemon/lib/auto-move.ts';
import {
  becauseOf,
  nearHold,
  nearLimitOn,
  nearLimitPercentOf,
  nearLimitSubjects,
  nearNoRoomWords,
  nearReadingOf,
  nearTargets,
} from '../../daemon/lib/auto-move-near.ts';
import { EMPTY_AUTO_MOVE_MEMORY, recordMove } from '../../daemon/lib/auto-move.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';

const NOW = Date.parse('2026-11-01T12:00:00.000Z');

/** `nearLimitPercent` is the Settings piece's field: until its schema is here, the rule reads it off the object it is handed. */
const config = (
  nearLimitPercent?: number,
  when: WardenConfig['autoMove']['when'] = ['rate_limited'],
): WardenConfig => ({
  ...DEFAULT_WARDEN_CONFIG,
  autoMove: {
    ...DEFAULT_WARDEN_CONFIG.autoMove,
    enabled: true,
    when,
    ...(nearLimitPercent === undefined ? {} : { nearLimitPercent }),
  } as WardenConfig['autoMove'],
});

const used = (fiveHour?: number, weekly?: number, at?: string) => ({
  usage: {
    fiveHour: fiveHour === undefined ? {} : { usedPercent: fiveHour, resetsAt: '2026-11-01T15:00:00.000Z' },
    weekly: weekly === undefined ? {} : { usedPercent: weekly },
    ...(at === undefined ? {} : { at }),
  },
});

const view = (
  id: string,
  turnState: 'your-turn' | 'working' | 'needs-input' | 'none' = 'your-turn',
  agent = 'claude-a-wrapper',
  status = 'running',
  mode: 'auto' | 'interactive' = 'auto',
): WardenSessionView =>
  ({
    config: { id, mode, agent, harness: 'claude', model: 'exact-model' },
    state: { status, ...(turnState === 'none' ? {} : { turnState }) },
    hasLiveMonitor: true,
  }) as WardenSessionView;

const fleetOf = (source: number | undefined, others: Record<string, number | undefined> = { b: 10, c: 10 }) =>
  facts({
    runtimes: [runtime('claude-a'), ...Object.keys(others).map(name => runtime(`claude-${name}`))],
    credentials: [
      credential('claude-a-login', { allowAutoMove: true, ...used(source) }),
      ...Object.entries(others).map(([name, percent]) =>
        credential(`claude-${name}-login`, { allowAutoMove: true, ...used(percent) }),
      ),
    ],
    tools: [tool('claude', true)],
  });

const subjectsOf = (source: number | undefined, cfg = config(), fleet = [view('s1')]) =>
  nearLimitSubjects(fleet, cfg, fleetOf(source), new Set());

describe('who is near its limit: only a fresh reading, only an idle turn, only under a setting', () => {
  it('should treat 95 as near and 94 as not, by default', () => {
    expect(subjectsOf(95).map(subject => subject.id)).toEqual(['s1']);
    expect(subjectsOf(94)).toEqual([]);
    expect(nearLimitPercentOf(config().autoMove)).toBe(95);
  });

  it('should follow the setting, and 100 turns it off', () => {
    expect(subjectsOf(90, config(90)).length).toBe(1);
    expect(subjectsOf(89, config(90)).length).toBe(0);
    expect(subjectsOf(99, config(100))).toEqual([]);
    expect(nearLimitOn(config(100))).toBe(false);
  });

  it('should be off when the limit trigger is not in the list, or moving is off', () => {
    expect(subjectsOf(99, config(95, ['login_ended']))).toEqual([]);
    const off: WardenConfig = { ...config(), autoMove: { ...config().autoMove, enabled: false } };
    expect(subjectsOf(99, off)).toEqual([]);
  });

  it('should read the tightest window: the weekly one when it is fuller than the 5-hour one', () => {
    const f = facts({
      runtimes: [runtime('claude-a')],
      credentials: [credential('claude-a-login', used(10, 97))],
      tools: [tool('claude', true)],
    });
    const [subject] = nearLimitSubjects([view('s1')], config(), f, new Set());
    expect(subject?.near?.usedPercent).toBe(97);
    expect(subject?.near?.window).toBe('week');
    expect(becauseOf(subject as AutoMoveSubject)).toBe('claude-a-wrapper is at 97% of its weekly limit');
  });

  it('should never move on a reading from the future or one that is not there', () => {
    const old = (at: string) =>
      facts({
        runtimes: [runtime('claude-a')],
        credentials: [credential('claude-a-login', used(99, undefined, at))],
        tools: [tool('claude', true)],
      });
    expect(nearLimitSubjects([view('s1')], config(), old('2026-11-01T12:30:00.000Z'), new Set())).toEqual([]);
    expect(subjectsOf(undefined)).toEqual([]);
  });

  it('should move off a login on an OLD reading that is still true: its reset is ahead, so it is at least that full', () => {
    const old = (at: string, fiveHour: object) =>
      facts({
        runtimes: [runtime('claude-a')],
        credentials: [credential('claude-a-login', { usage: { fiveHour, weekly: {}, at } })],
        tools: [tool('claude', true)],
      });
    const ahead = { usedPercent: 96, resetsAt: '2026-11-01T15:00:00.000Z' };
    const [subject] = nearLimitSubjects([view('s1')], config(), old('2026-11-01T11:00:00.000Z', ahead), new Set());
    expect(subject?.near).toEqual({ usedPercent: 96, window: '5h', resetsAt: '2026-11-01T15:00:00.000Z' });
    // The window has reset since, or the reading names no reset: an old number proves nothing.
    const passed = { usedPercent: 96, resetsAt: '2026-11-01T11:30:00.000Z' };
    expect(nearLimitSubjects([view('s1')], config(), old('2026-11-01T11:00:00.000Z', passed), new Set())).toEqual([]);
    expect(
      nearLimitSubjects([view('s1')], config(), old('2026-11-01T11:00:00.000Z', { usedPercent: 96 }), new Set()),
    ).toEqual([]);
    // A target is never judged on an old reading.
    const f = old('2026-11-01T11:00:00.000Z', { usedPercent: 10, resetsAt: '2026-11-01T15:00:00.000Z' });
    expect(nearReadingOf(f.runtimes[0] as never, f)).toBeUndefined();
  });

  it('should leave out a ferret in a turn, parked on a question, already on a limit, or whose turn is unknown', () => {
    const fleet = [
      view('working', 'working'),
      view('asking', 'needs-input'),
      view('unknown', 'none'),
      view('limited', 'your-turn', 'claude-a-wrapper', 'rate_limited'),
      view('done', 'your-turn', 'claude-a-wrapper', 'stopped'),
      view('idle'),
    ];
    expect(subjectsOf(99, config(), fleet).map(subject => subject.id)).toEqual(['idle']);
  });

  it('should leave a ferret to another trigger when it is already a subject of one', () => {
    const subjects = nearLimitSubjects([view('s1')], config(), fleetOf(99), new Set(['s1']));
    expect(subjects).toEqual([]);
  });

  it('should keep the limit trigger for the subject, so every other rule treats it as today', () => {
    expect(subjectsOf(99)[0]?.trigger).toBe('rate_limited');
    expect(becauseOf(subjectsOf(96)[0] as AutoMoveSubject)).toBe('claude-a-wrapper is at 96% of its 5-hour limit');
  });
});

describe('the quiet moment: nothing is said when it is not one', () => {
  const subject = (mode: 'auto' | 'interactive' = 'auto'): AutoMoveSubject => ({
    id: 's1',
    agent: 'claude-a-wrapper',
    harness: 'claude',
    mode,
    trigger: 'rate_limited',
    near: { usedPercent: 96, window: '5h' },
  });
  const ports = (parts: Partial<Parameters<typeof nearHold>[0]> = {}): Parameters<typeof nearHold>[0] => ({
    ownerHold: async () => undefined,
    blockingJobs: async () => [],
    ...parts,
  });
  const hold = async (parts?: Partial<Parameters<typeof nearHold>[0]>, mode: 'auto' | 'interactive' = 'auto') =>
    await nearHold(ports(parts), subject(mode), EMPTY_AUTO_MOVE_MEMORY, config(), NOW);

  it('should be quiet when nothing holds it', async () => {
    expect(await hold()).toBeUndefined();
  });

  it('should hold for a program of its own, an unreadable job list, and the owner holding it', async () => {
    expect(await hold({ blockingJobs: async () => [{ pid: 1 }] })).toBe('a program of its own is running');
    expect(
      await hold({
        blockingJobs: async () => {
          throw new Error('x');
        },
      }),
    ).toBe('its jobs could not be read');
    expect(await hold({ ownerHold: async () => 'it has an input open for the owner' })).toBe(
      'it has an input open for the owner',
    );
    expect(
      await hold({
        ownerHold: async () => {
          throw new Error('x');
        },
      }),
    ).toBe('its owner hold could not be read');
  });

  it('should hold when it was moved three times within the hour, and not before', async () => {
    const twice = recordMove(recordMove(EMPTY_AUTO_MOVE_MEMORY, 's1', NOW - 120_000), 's1', NOW - 60_000);
    expect(await nearHold(ports(), subject(), twice, config(), NOW)).toBeUndefined();
    const thrice = recordMove(twice, 's1', NOW - 30_000);
    expect(await nearHold(ports(), subject(), thrice, config(), NOW)).toBe('moved as often as one hour allows');
  });

  it('should move a ferret the owner drives only with a screen read that says nobody types', async () => {
    expect(await hold({}, 'interactive')).toBe('its screen cannot be read');
    expect(await hold({ drivenQuiet: async () => 'someone is typing in it' }, 'interactive')).toBe(
      'someone is typing in it',
    );
    expect(
      await hold(
        {
          drivenQuiet: async () => {
            throw new Error('x');
          },
        },
        'interactive',
      ),
    ).toBe('its screen could not be read');
    expect(await hold({ drivenQuiet: async () => undefined }, 'interactive')).toBeUndefined();
  });
});

describe('where to: fresh, under the threshold, with more room than the source, one per login per sweep', () => {
  const source = (): AutoMoveSubject => subjectsOf(97)[0] as AutoMoveSubject;
  const targetsOf = (others: Record<string, number | undefined>, placed: string[] = []) => {
    const f = fleetOf(97, others);
    return nearTargets(
      f.runtimes.filter(row => row.name !== 'claude-a'),
      f,
      source(),
      config(),
      new Set(placed),
    ).map(row => row.name);
  };

  it('should keep a login with room and drop one at or over the threshold', () => {
    expect(targetsOf({ b: 80, c: 95, d: 96 })).toEqual(['claude-b']);
  });

  it('should drop a login with no reading, and one as full as the source', () => {
    expect(targetsOf({ b: undefined })).toEqual([]);
    expect(targetsOf({ b: 97 })).toEqual([]);
  });

  it('should take a target reading up to 90 seconds old, and no older: asked again or no move', () => {
    const aged = (secondsOld: number) => {
      const at = new Date(NOW - secondsOld * 1000).toISOString();
      const f = facts({
        runtimes: [runtime('claude-a'), runtime('claude-b')],
        credentials: [
          credential('claude-a-login', { allowAutoMove: true, ...used(97) }),
          credential('claude-b-login', {
            allowAutoMove: true,
            usage: { fiveHour: { usedPercent: 10 }, weekly: {}, at },
          }),
        ],
        tools: [tool('claude', true)],
      });
      return nearTargets(f.runtimes.slice(1), f, subjectsOf(97)[0] as AutoMoveSubject, config(), new Set()).map(
        r => r.name,
      );
    };
    expect(aged(89)).toEqual(['claude-b']);
    expect(aged(91)).toEqual([]);
    expect(aged(-60)).toEqual([]);
  });

  it('should not read a target as full from a window that has reset since, or as room when the pane says it is cut', () => {
    const f = facts({
      runtimes: [runtime('claude-a'), runtime('claude-b')],
      credentials: [
        credential('claude-a-login', { allowAutoMove: true, ...used(97) }),
        credential('claude-b-login', {
          allowAutoMove: true,
          usage: {
            fiveHour: { usedPercent: 99, resetsAt: '2026-11-01T11:00:00.000Z' },
            weekly: { usedPercent: 20 },
            at: '2026-11-01T11:59:30.000Z',
          },
        }),
      ],
      tools: [tool('claude', true)],
    });
    const source = subjectsOf(97)[0] as AutoMoveSubject;
    expect(nearTargets(f.runtimes.slice(1), f, source, config(), new Set()).map(r => r.name)).toEqual(['claude-b']);
    const cut = { ...f, paneLimits: new Map([['claude-b-login', { notice: 'limit', spend: false }]]) } as never;
    expect(nearTargets(f.runtimes.slice(1), cut, source, config(), new Set())).toEqual([]);
  });

  it('should give each login one ferret in a sweep', () => {
    expect(targetsOf({ b: 10, c: 10 }, ['claude-b-wrapper'])).toEqual(['claude-c']);
    expect(targetsOf({ b: 10 }, ['claude-b-wrapper'])).toEqual([]);
  });

  it('should word the no-room line with the window and its reset, and key it by login and window', () => {
    const words = nearNoRoomWords(source());
    expect(words.detail).toContain('is at 97% of its 5-hour limit');
    expect(words.detail).toMatch(/It resets Nov 1, 7:00\sAM PST/u);
    expect(words.key).toBe('near|claude-a-wrapper|5h|2026-11-01T15:00:00.000Z');
  });

  it('should say the logins are not marked, not "no room", when a login has room and only the marks are missing', () => {
    const words = nearNoRoomWords(source(), undefined, 'claude-b-wrapper, claude-c-wrapper');
    expect(words.detail).toContain('automatic moves are not allowed for claude-b-wrapper, claude-c-wrapper');
    expect(words.detail).toContain('Allow automatic moves');
    expect(words.detail).toContain('fy ferret move');
    expect(words.detail).not.toContain('no other login has room');
    expect(words.key).toBe('near|claude-a-wrapper|5h|2026-11-01T15:00:00.000Z|not-marked');
    expect(nearNoRoomWords(source()).detail).toContain('no other login has room');
    // Only the hour after the notice still runs: it says when, and never "allow them", for they are.
    const soon = nearNoRoomWords(source(), undefined, 'claude-b-wrapper', 'Dec 30, 1:00 AM PST');
    expect(soon.detail).toContain('automatic moves begin Dec 30, 1:00 AM PST. Until then you can move it yourself');
    expect(soon.detail).not.toContain('Allow them');
    expect(soon.key).toEndWith('|hour');
  });

  it('should read a runtime with no credential row as no reading', () => {
    const f = facts({ runtimes: [runtime('claude-a')], credentials: [], tools: [tool('claude', true)] });
    expect(nearReadingOf(f.runtimes[0] as never, f)).toBeUndefined();
  });
});
