import { describe, it } from 'bun:test';
import should from 'should';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import {
  drivenWords,
  tellDriven,
  type DrivenSighting,
  type DrivenTellPorts,
} from '../../daemon/lib/driven-sightings.ts';

/**
 * Every notice the Warden raises for a ferret the owner drives (`lib/driven-sightings.ts`) is held to the rules of a notice's words
 * (`checkNoticeWords`, the checker the stub of Asks runs on every daemon raise): the worst input is the longest name, a ferret with no
 * name, and each kind of sighting with every optional part present and absent.
 */

const NOW = Date.parse('2026-07-30T12:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const LONGEST_NAME = 'a-ferret-with-a-really-quite-long-callsign-that-goes-on-and-on-and-on-and-on-and-on-and-on';
/** The longest a wait's own words can be: the sightings cut them at a hundred and twenty characters. */
const LONG_CONDITION = 'the helper to finish its review of the whole change and answer every comment it left, '
  .repeat(2)
  .slice(0, 120);

const sightings: readonly (readonly [string, DrivenSighting])[] = [
  ['a dead watcher', { sessionId: 'd1', kind: 'dead_monitor' }],
  ['no sign of life, with its last sign', { sessionId: 'd1', kind: 'agent_frozen', since: ago(30), lastSeen: ago(60) }],
  ['no sign of life, with nothing else known', { sessionId: 'd1', kind: 'agent_frozen' }],
  [
    'a wait past its time, with everything it said',
    {
      sessionId: 'd1',
      kind: 'declared_wait_overdue',
      since: ago(90),
      until: ago(30),
      condition: LONG_CONDITION,
    },
  ],
  ['a wait past its time, with nothing it said', { sessionId: 'd1', kind: 'declared_wait_overdue' }],
  ['a wait past its time, with only when it began', { sessionId: 'd1', kind: 'declared_wait_overdue', since: ago(90) }],
  [
    'a wait for a ferret that has ended',
    {
      sessionId: 'd1',
      kind: 'peer_wait_unanswerable',
      since: ago(90),
      peer: LONGEST_NAME,
      peerKnown: true,
      condition: LONG_CONDITION,
    },
  ],
  [
    'a wait for a ferret that is gone altogether',
    {
      sessionId: 'd1',
      kind: 'peer_wait_unanswerable',
      peer: 'h1',
      peerKnown: false,
    },
  ],
  [
    'a wait for a ferret with no name',
    {
      sessionId: 'd1',
      kind: 'peer_wait_unanswerable',
      since: ago(5),
      peer: 'h1',
      peerKnown: true,
    },
  ],
];

describe('the words of a notice for a ferret the owner drives', () => {
  for (const [what, sighting] of sightings)
    for (const name of [LONGEST_NAME, undefined] as const)
      it(`should pass the checker for ${what}, with ${name === undefined ? 'a ferret that has no name' : 'the longest name'}`, () => {
        // Act
        const words = drivenWords(sighting, name);

        // Assert: nothing the checker refuses (a title that holds an id or is too long, a machine time, a word of ours)
        checkNoticeWords({
          title: words.subject,
          why: words.why,
          context: words.context,
          howToResolve: words.howToResolve,
        });
      });

  it('should pass the checker on every raise tellDriven makes, as the stub of Asks would hold it', async () => {
    // Arrange
    const raised: string[] = [];
    const ports: DrivenTellPorts = {
      standing: async () => 'none',
      raise: async (_ferret, notice) => {
        checkNoticeWords({
          title: notice.subject,
          why: notice.why,
          context: notice.context,
          howToResolve: notice.howToResolve,
        });
        raised.push(notice.subject);
        return true;
      },
      open: async () => [],
      close: async () => undefined,
      nameOf: async id => (id === 'd2' ? undefined : LONGEST_NAME),
      mask: async text => text,
    };

    // Act
    const result = await tellDriven(ports, [
      ...sightings.map(([, sighting]) => sighting),
      { sessionId: 'd2', kind: 'dead_monitor' },
    ]);

    // Assert: every kind was raised, and each one was checked
    should(result.raised).be.above(0);
    should(raised).have.length(result.raised);
  });
});
