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
const stuck = (
  extra: {
    readonly lastActiveWorkAt?: string;
    readonly lastFooterOnlyAt?: string;
    readonly lastRealChildAt?: string;
    readonly subprocessKey?: string | undefined;
    readonly turnState?: 'working' | 'your-turn';
  } = {},
  minutes = 20,
) =>
  session({
    id: 's1',
    status: 'running',
    state: {
      turn: 4,
      turnState: 'working',
      startedAt: iso(NOW - 86_400_000),
      lastSubprocessAt: iso(NOW - 5_000),
      subprocessSince: iso(NOW - minutes * MINUTE),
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
    should(seenFirst).eql(['s1|sus_subprocess|cmd:pid:40']);
    should(subject.raises.length).be.above(0);
    should(subject.state().susSeen).eql(['s1|sus_subprocess|cmd:pid:40']);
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
    should(subject.state().susSeen).eql(['s1|sus_subprocess|cmd:pid:40']);
  });

  it('should not flag a ferret whose pane shows the working indicator, and so tell nobody', async () => {
    // Arrange
    const subject = harness({
      config: layers,
      fleet: [stuck({ lastActiveWorkAt: iso(NOW - 5_000) }, 15)],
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

  it('should remember a sighting even when the reports cannot be read, so the next sweep confirms it', async () => {
    // Arrange: A sees it, B cannot read the reports, C sees it again
    let readable = true;
    const subject = harness({
      config: layers,
      fleet: [stuck()],
      guard: unsure,
      verdicts: async () => (readable ? [] : undefined),
    });
    await subject.service.run({ force: false });
    readable = false;

    // Act
    await subject.service.run({ force: false });
    const afterBlind = subject.state().susSeen;
    readable = true;
    await subject.service.run({ force: false });

    // Assert: it stood on A and on B, so C tells the owner
    should(afterBlind).eql(['s1|sus_subprocess|cmd:pid:40']);
    should(subject.raises.length).be.above(0);
  });

  it('should not let a blind sweep confirm a flag that was gone before it', async () => {
    // Arrange: A sees it, B (blind) does not see it any more, C sees it again
    const subject = harness({ config: layers, fleet: [stuck()], guard: unsure, verdicts: async () => undefined });
    await subject.service.run({ force: false });
    subject.setFleet([session({ id: 's1', status: 'running', state: { turn: 4, turnState: 'working' } })]);
    await subject.service.run({ force: false });
    subject.setFleet([stuck()]);

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.state().susSeen).eql(['s1|sus_subprocess|cmd:pid:40']);
    should(subject.raises).be.empty();
  });

  it('should keep the first sighting across a daemon restart: a fresh service over the stored state confirms it', async () => {
    // Arrange
    const first = harness({ config: layers, fleet: [stuck()], guard: unsure });
    await first.service.run({ force: false });
    const restarted = harness({ config: layers, fleet: [stuck()], guard: unsure, state: first.state() });

    // Act
    await restarted.service.run({ force: false });

    // Assert
    should(first.raises).be.empty();
    should(restarted.raises.length).be.above(0);
  });

  it('should treat a different command of the same ferret as a new episode that needs its own second look', async () => {
    // Arrange: the sweep before saw another command stuck
    const subject = harness({
      config: layers,
      fleet: [stuck()],
      guard: unsure,
      state: { susSeen: ['s1|sus_subprocess|cmd:pid:99'] },
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.raises).be.empty();
    should(subject.state().susSeen).eql(['s1|sus_subprocess|cmd:pid:40']);
  });

  it('should flag a command under an unchanged working screen after the extended limit, and tell the owner on the sweep after', async () => {
    // Arrange: 25 minutes of the same screen over the same child, the indicator still painted
    const subject = harness({
      config: layers,
      fleet: [stuck({ lastActiveWorkAt: iso(NOW - 5_000) }, 25)],
      guard: unsure,
    });

    // Act
    await subject.service.run({ force: false });
    const first = subject.raises.length;
    await subject.service.run({ force: false });

    // Assert
    should(first).equal(0);
    should(subject.raises.length).be.above(0);
  });

  /** A ferret at its prompt, its only live child the harness's background-terminal footer: no concrete command. */
  const footerOnly = (hours = 4) =>
    stuck({ lastFooterOnlyAt: iso(NOW - 5_000), turnState: 'your-turn', subprocessKey: undefined }, hours * 60);

  /** The same ferret, but the command is a real one (pid 40) that was seen on its own on the last look. */
  const realBesideFooter = (hours = 4) =>
    stuck(
      { lastFooterOnlyAt: iso(NOW - 40_000), lastRealChildAt: iso(NOW - 5_000), turnState: 'your-turn' },
      hours * 60,
    );

  it('should tell nobody of a footer-only child after the turn, hours long', async () => {
    // Arrange
    const subject = harness({ config: layers, fleet: [footerOnly()], guard: unsure });

    // Act
    await subject.service.run({ force: false });
    await subject.service.run({ force: false });

    // Assert
    should(subject.raises).be.empty();
    should(subject.state().susSeen ?? []).eql([]);
  });

  it('should still tell the owner of a real command beside a footer, on the second sweep', async () => {
    // Arrange
    const subject = harness({ config: layers, fleet: [realBesideFooter()], guard: unsure });

    // Act
    await subject.service.run({ force: false });
    const first = subject.raises.length;
    await subject.service.run({ force: false });

    // Assert
    should(first).equal(0);
    should(subject.state().susSeen).eql(['s1|sus_subprocess|cmd:pid:40']);
    should(subject.raises.length).be.above(0);
  });

  it('should tell the owner of it with every model layer off, and not twice', async () => {
    // Arrange
    const subject = harness({ config: enabled({ layers: { jev: false, llm: false } }), fleet: [realBesideFooter()] });

    // Act
    await subject.service.run({ force: false });
    await subject.service.run({ force: false });
    await subject.service.run({ force: false });

    // Assert
    should(subject.raises.length).be.above(0);
    should(new Set(subject.raises.map(raise => raise.request.subjectKey)).size).equal(1);
  });

  it('should still raise an explicit NEEDS_HUMAN verdict for a footer-only ferret: the second look guards only the detector', async () => {
    // Arrange
    const verdict = {
      at: iso(NOW - 60_000),
      targetSession: 's1',
      anomalyKind: 'sus_subprocess' as const,
      verdict: 'needs_human' as const,
      explicitNeedsHuman: true,
      reason: 'It needs a person.',
      reportPath: '/state/warden/reports/r1.md',
    };
    const subject = harness({
      config: layers,
      fleet: [realBesideFooter()],
      guard: unsure,
      verdicts: async () => [verdict],
      state: { susSeen: ['s1|sus_subprocess|cmd:pid:40'] },
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.raises.length).be.above(0);
  });
});
