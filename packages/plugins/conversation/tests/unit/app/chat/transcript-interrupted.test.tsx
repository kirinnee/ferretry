/**
 * A ferret whose turn a daemon restart cut off is not working, so the page has no turn to hang a live line on. The transcript
 * still says the runner's sentence where the live line would be (D1 review r2, finding 3: the stopped session's frame used to
 * reach the page and be dropped there).
 */
import { describe, expect, test } from 'bun:test';
import type { FerretLiveActivity } from '@ferretry/core-ferrets/contract';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { ensureDom as installDom } from '@ferretry/app/testing';

installDom();
import { render, run } from '@ferretry/app/testing';

const CUT = 'the daemon restarted while this turn was running; it was not finished';
const frame = (overrides: Partial<FerretLiveActivity> = {}): FerretLiveActivity => ({
  sessionId: 's1',
  at: '2026-10-18T07:00:05.000Z',
  ...overrides,
});
const noted = (view: ReturnType<typeof render>) => view.root.findAllByProps({ 'data-activity-interrupted': '' });

describe('Transcript with a turn a restart cut off', () => {
  test('says the sentence with no turn working, and not once the daemon stops marking the frame', () => {
    const view = render(
      <Transcript
        daemonId="daemon-a"
        entries={[]}
        live={frame({ verb: CUT, interrupted: true })}
        sessionId="s1"
        turnStartedAt={null}
      />,
    );
    expect(noted(view)).toHaveLength(1);
    run(() =>
      view.update(
        <Transcript daemonId="daemon-a" entries={[]} live={frame({ verb: CUT })} sessionId="s1" turnStartedAt={null} />,
      ),
    );
    expect(noted(view)).toHaveLength(0);
    run(() => view.unmount());
  });

  test("draws it in no working turn's place: a busy page shows its own live line instead", () => {
    const view = render(
      <Transcript
        busy
        daemonId="daemon-a"
        entries={[]}
        live={frame({ verb: CUT, interrupted: true })}
        sessionId="s1"
        turnStartedAt="2026-10-18T07:00:00.000Z"
      />,
    );
    expect(noted(view)).toHaveLength(0);
    run(() => view.unmount());
  });
});
