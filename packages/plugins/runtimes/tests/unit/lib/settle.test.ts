/** What a launch file is told before it starts its tool, and in which words nothing is started. */
import { describe, expect, it } from 'bun:test';
import { settleOutcome, type SettleSeams, windowSentence } from '../../../daemon/lib/service/settle.ts';
import type { WindowsAt } from '../../../daemon/lib/service/windows.ts';

const manifest = (beside?: object) => ({
  runtimes: [{ id: 'r-1', name: 'work' }],
  accounts: [
    { id: 'r-1', kind: 'claude', home: '/h/r-1', wrapper: '/bin/work', ...(beside === undefined ? {} : { beside }) },
  ],
});

const ask = async (over: {
  readonly lines?: string;
  readonly marked?: boolean;
  readonly at?: WindowsAt;
  readonly name?: string;
  readonly before?: object;
  readonly seams?: Partial<SettleSeams>;
}) => {
  const seen: string[] = [];
  const outcome = await settleOutcome(
    {
      name: over.name ?? 'work',
      login: 'mine',
      plan: { manifest: manifest({ place: 'signed-in', leftOut: ['A'] }) } as never,
      published: manifest(over.before ?? { place: 'open', leftOut: ['A'] }) as never,
    },
    {
      homeStanding: async (_plan, home) => {
        seen.push(home);
        return { lines: (over.lines ?? 'stand') as never, marked: over.marked === true };
      },
      windows: {
        settled: async at => {
          seen.push(JSON.stringify(at));
          return over.at ?? { now: 'none' };
        },
      },
      publish: async () => void seen.push('published'),
      ...over.seams,
    },
  );
  return { outcome, seen };
};

describe('a launch file asks before it starts its tool', () => {
  it('should start it at once when the home and the launch file say what they should', async () => {
    expect(await ask({})).toEqual({ outcome: { outcome: 'settled' }, seen: ['/h/r-1'] });
    expect((await ask({ seams: { homeStanding: undefined as never } })).outcome).toEqual({ outcome: 'settled' });
  });

  it('should write the files anew when a line would change, something waits, or another part of the profile counts', async () => {
    const at = JSON.stringify({ harness: 'claude', home: '/h/r-1', wrapper: '/bin/work' });
    expect(await ask({ lines: 'move' })).toEqual({
      outcome: { outcome: 'changed' },
      seen: ['/h/r-1', at, 'published'],
    });
    expect(await ask({ marked: true })).toEqual({ outcome: { outcome: 'changed' }, seen: ['/h/r-1', 'published'] });
    expect((await ask({ before: { leftOut: [] } })).seen).toContain('published');
    expect((await ask({ before: { leftOut: ['A'], address: 'https://one.example' } })).seen).toContain('published');
    expect((await ask({ lines: 'move', seams: { windows: undefined as never } })).seen).toEqual([
      '/h/r-1',
      'published',
    ]);
  });

  it('should start nothing, write nothing and say why with a way out', async () => {
    for (const [over, reason] of [
      [
        { lines: 'doubt' },
        'Ferretry cannot tell what login "mine" is signed in with, and this profile sends it to another address. Put the address on the login, or, if its sign-in file is damaged, sign in to it again.',
      ],
      [
        { lines: 'unread' },
        'The settings file of "work" is a link, too large or no whole document, so Ferretry cannot settle it. Start it from Ferretry instead.',
      ],
      [{ name: 'gone' }, '"gone" is not on this computer any more.'],
      [
        { lines: 'move', at: { now: 'open', found: 'claude, number 4711, open for 3 hours' } },
        'Another window of "work" is still open (claude, number 4711, open for 3 hours), and where it goes may not change under it. Close it, then start this one again.',
      ],
      [
        { lines: 'move', at: { now: 'hidden', found: 'claude, number 4711' } },
        'Ferretry cannot see whether an open window (claude, number 4711) belongs to "work". Close it, or start "work" from Ferretry instead.',
      ],
      [{ lines: 'move', at: { now: 'starting' } }, 'Another start of "work" is under way. Try again in a moment.'],
      [
        { lines: 'move', at: { now: 'unknown' } },
        'Ferretry cannot see whether another window of "work" is open. Start it from Ferretry instead.',
      ],
    ] as const) {
      const { outcome, seen } = await ask(over);
      expect(outcome).toEqual({ outcome: 'refused', reason });
      expect(seen).not.toContain('published');
    }
    expect(windowSentence('work', { now: 'none' })).toBeUndefined();
  });
});
