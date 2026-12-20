import { describe, it } from 'bun:test';
import should from 'should';
import { enabled, harness, NOW, no, session, triageable, yes } from './sweep-harness.ts';

/**
 * "X is stuck in a command" must never reach the owner on a ferret that was merely busy for one sweep (19 Dec: six owner
 * agenda items in ten minutes at load 90, every ferret working or idle with background shells). A stuck flag is told to the
 * owner only once it has stood on two sweeps; the flag, Jev and the investigations are not delayed.
 */

const MINUTE = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const layers = enabled({ layers: { jev: true, llm: false } });

/** A ferret whose one command has run 20 minutes with nothing moving. */
const stuck = (extra: { readonly lastActiveWorkAt?: string } = {}) =>
  session({
    id: 's1',
    status: 'running',
    state: {
      turn: 4,
      turnState: 'working',
      startedAt: iso(NOW - 86_400_000),
      lastSubprocessAt: iso(NOW - 5_000),
      subprocessSince: iso(NOW - 20 * MINUTE),
      subprocessKey: 'pid:40',
      ...extra,
    },
  });

const unsure = [{ answers: { waiting_on_real: yes(0.96), wait_reasonable: no(0.58) } }];

describe('a stuck-command flag and the owner’s agenda', () => {
  it('should tell the owner on the second sweep that sees it, not the first', async () => {
    // Arrange
    const subject = harness({ config: layers, fleet: [stuck()], guard: unsure });

    // Act
    await subject.service.run({ force: false });
    const afterFirst = subject.raises.length;
    const seenFirst = subject.state().susSeen;
    await subject.service.run({ force: false });

    // Assert
    should(afterFirst).equal(0);
    should(seenFirst).eql(['s1|sus_subprocess']);
    should(subject.raises.length).be.above(0);
    should(subject.state().susSeen).eql(['s1|sus_subprocess']);
  });

  it('should never tell the owner of a flag that was gone by the next sweep, and forget it', async () => {
    // Arrange
    const subject = harness({ config: layers, fleet: [stuck()], guard: unsure });
    await subject.service.run({ force: false });

    // Act: the command finished
    subject.setFleet([session({ id: 's1', status: 'running', state: { turn: 4, turnState: 'working' } })]);
    await subject.service.run({ force: false });
    subject.setFleet([stuck()]);
    await subject.service.run({ force: false });

    // Assert: seen once again, not yet twice in a row
    should(subject.raises).be.empty();
    should(subject.state().susSeen).eql(['s1|sus_subprocess']);
  });

  it('should not flag a ferret whose pane shows the working indicator, and so tell nobody', async () => {
    // Arrange
    const subject = harness({
      config: layers,
      fleet: [stuck({ lastActiveWorkAt: iso(NOW - 5_000) })],
      guard: unsure,
    });

    // Act
    await subject.service.run({ force: false });
    await subject.service.run({ force: false });

    // Assert
    should(subject.raises).be.empty();
    should(subject.state().susSeen ?? []).eql([]);
  });

  it('should still tell the owner of every other kind of flag on the first sweep', async () => {
    // Arrange
    const subject = harness({
      config: layers,
      fleet: [triageable('s2')],
      guard: [{ answers: { finished_on_purpose: no(0.42) } }],
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.raises).have.length(1);
  });
});
