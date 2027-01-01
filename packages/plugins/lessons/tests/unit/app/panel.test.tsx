import { afterEach, describe, expect, it } from 'bun:test';
import { forgetPageLines, installManualClock, interact, pageSays } from '@ferretry/app/testing';
import { FerretLessonsPanel, type FerretLessonsPanelProps } from '../../../app/src/ferret-lessons-panel.tsx';
import { lessonsSurfaces } from '../../../app/src/surfaces.tsx';
import { byText, click, textOf, waitFor, waitForText } from '../../support/app/dom-helpers.ts';
import { type Mounted, mount, must } from '../../support/app/dom.ts';
import { AT, type FakeLessonsDaemon, fakeLessonsDaemon } from '../../support/app/lessons.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  forgetPageLines();
});

const panel = (daemon: FakeLessonsDaemon, props: Partial<FerretLessonsPanelProps> = {}) => (
  <FerretLessonsPanel
    connection={daemon.connection}
    ferretId="ferret-hadi"
    // A running scan is re-read every 2s in production; at that pace the next read raced every wait below.
    scanPollMs={5}
    {...props}
  />
);

/** Opens the scan dialog and runs out its 400 ms estimate debounce on a manual clock (the page's timers), so no real time passes. */
const openScan = async (root: HTMLElement): Promise<void> => {
  const clock = installManualClock();
  try {
    await click(byText(root, 'button', 'Scan this ferret for lessons'));
    await interact(async () => {
      clock.advance(400);
      await new Promise<void>(resolve => setImmediate(resolve));
    });
  } finally {
    clock.restore();
  }
};

const passiveSwitch = (root: HTMLElement) => must(root.querySelector<HTMLInputElement>('[role="switch"]'), 'switch');

describe('Lessons in a ferret’s toolbar', () => {
  it('stacks its rows in a column on every width, so a phone sheet never pushes the scan row off the edge', async () => {
    mounted = await mount(panel(fakeLessonsDaemon()));
    const wrapper = must(mounted.container.querySelector('[data-ferret-lessons]'), 'the lessons rows');
    expect(wrapper.className).toContain('flex-col');
    expect(wrapper.className).not.toContain('flex-row');
  });

  it('reads the directory of ferrets only for the scan dialog: it is the longest answer of the options and nothing else shows it', async () => {
    const daemon = fakeLessonsDaemon();
    const asked = () => daemon.calls.filter(call => call.route === 'GET /v1/lessons/directory').length;
    const { FerretLessons } = lessonsSurfaces(daemon.connection);
    mounted = await mount(<FerretLessons subject="ferret-hadi" />);
    const root = mounted.container;
    await waitFor(() => !passiveSwitch(root).disabled, 'the switch to enable');
    expect(asked()).toBe(0);
    expect(daemon.calls.filter(call => call.route === 'GET /v1/lessons/ferrets').map(call => call.query)).toEqual([
      { ferret: 'ferret-hadi' },
    ]);
    await openScan(root);
    await waitFor(() => asked() === 1, 'the directory for the dialog');
  });

  it('switches passive lessons, saying what the daemon did, and reports a refusal beside it', async () => {
    const daemon = fakeLessonsDaemon();
    daemon.state.ferrets = [{ ferretId: 'ferret-hadi', passive: false, since: AT, setBy: 'default' }];
    mounted = await mount(panel(daemon));
    const root = mounted.container;
    await waitFor(() => daemon.calls.some(call => call.route === 'GET /v1/lessons/ferrets'), 'the ferrets read');
    await waitFor(() => !passiveSwitch(root).disabled, 'the switch to enable');
    expect(passiveSwitch(root).checked).toBe(false);
    expect(textOf(root)).toContain('Off');
    await click(passiveSwitch(root));
    await waitFor(() => pageSays('answer').length === 1, 'the note');
    expect(pageSays('answer')).toEqual(['A ferret: Re-instructed; it costs one turn.']);
    expect(daemon.calls.at(-1)).toMatchObject({
      route: 'PATCH /v1/ferrets/:ferretId/lessons',
      params: { ferretId: 'ferret-hadi' },
      body: { passive: true },
    });
    await waitFor(() => passiveSwitch(root).checked, 'the switch to flip on');
    expect(textOf(root)).toContain('On');

    daemon.once('PATCH /v1/ferrets/:ferretId/lessons', {
      refuse: { status: 403, code: 'grant_refused', message: 'fleet.use is closed' },
    });
    await click(passiveSwitch(root));
    await waitFor(() => pageSays('refused').length === 1, 'the refusal');
    expect(pageSays()).toEqual(['A ferret’s Passive lessons were not switched: fleet.use is closed']);
  });

  it('looks again when the answer got lost, and says how the switch really stands', async () => {
    const daemon = fakeLessonsDaemon();
    daemon.state.ferrets = [{ ferretId: 'ferret-hadi', passive: false, since: AT, setBy: 'default' }];
    mounted = await mount(panel(daemon));
    const root = mounted.container;
    await waitFor(() => !passiveSwitch(root).disabled, 'the switch to enable');
    // It was switched, and the answer never came.
    daemon.once('PATCH /v1/ferrets/:ferretId/lessons', async () => {
      daemon.state.ferrets = [{ ferretId: 'ferret-hadi', passive: true, since: AT, setBy: 'owner' }];
      throw new Error('socket closed');
    });
    await click(passiveSwitch(root));
    await waitFor(() => pageSays('answer').length === 1, 'what is true');
    expect(pageSays()).toEqual(['A ferret: Passive lessons are on.']);
    await waitFor(() => passiveSwitch(root).checked, 'the switch to show it');
  });

  it('opens the scan dialog scoped to this ferret, and View in Lessons goes to the screen', async () => {
    const daemon = fakeLessonsDaemon();
    const viewed: string[] = [];
    mounted = await mount(panel(daemon, { onViewLessons: () => viewed.push('screen') }));
    const root = mounted.container;
    await openScan(root);
    await waitForText(root, 'Nothing runs until you press Start.');
    const estimate = daemon.calls.find(call => call.route === 'POST /v1/lessons/scan/estimate');
    expect(estimate?.body).toEqual({ scope: { kind: 'ferrets', ferretIds: ['ferret-hadi'] } });
    // The scan never starts by itself.
    expect(daemon.calls.some(call => call.route === 'POST /v1/lessons/scan')).toBe(false);
    await click(byText(root, 'button', 'Start scan'));
    await waitForText(root, 'You can close this; the scan keeps going');
    daemon.state.scan = { ...must(daemon.state.scan, 'scan'), state: 'finished', added: 1, done: 4 };
    await waitForText(root, 'Added 1 lesson to To review.');
    await click(byText(root, 'button', 'View in Lessons'));
    expect(viewed).toEqual(['screen']);
    expect(root.querySelector('[role="dialog"]')).toBeNull();

    await click(byText(root, 'button', 'Scan this ferret for lessons'));
    await waitForText(root, 'Scan for lessons');
    await click(byText(root, 'footer button', 'Cancel'));
    expect(root.querySelector('[role="dialog"]')).toBeNull();
  });

  it('says what a scan with nothing to read found, though it ended before any read saw it running', async () => {
    const daemon = fakeLessonsDaemon();
    daemon.state.onStart = {
      runId: 'r-empty',
      state: 'finished',
      total: 0,
      done: 0,
      startedAt: AT,
      finishedAt: AT,
      added: 0,
      merged: 0,
      message: 'no ferrets in this scope have a transcript to read',
    };
    mounted = await mount(panel(daemon));
    const root = mounted.container;
    await openScan(root);
    await waitForText(root, 'Nothing runs until you press Start.');
    await click(byText(root, 'button', 'Start scan'));
    await waitForText(root, 'No new lessons — no ferrets in this scope have a transcript to read.');
    expect(root.querySelector('[data-lessons-scan-dialog="finished"]')).not.toBeNull();
  });

  it('a View in Lessons with no screen to go to just closes', async () => {
    const daemon = fakeLessonsDaemon();
    daemon.state.scan = { runId: 'r', state: 'running', total: 2, done: 0, startedAt: AT, added: 0, merged: 0 };
    mounted = await mount(panel(daemon));
    const root = mounted.container;
    await click(byText(root, 'button', 'Scan this ferret for lessons'));
    await waitForText(root, 'Reading ferret 1 of 2…');
    daemon.state.scan = { ...daemon.state.scan, state: 'finished', done: 2 };
    await waitForText(root, 'No new lessons.');
    await click(byText(root, 'button', 'View in Lessons'));
    expect(root.querySelector('[role="dialog"]')).toBeNull();
  });

  it('keeps the switch disabled, never off, for a daemon that cannot answer, says so, and looks again when asked', async () => {
    const daemon = fakeLessonsDaemon();
    daemon.once('GET /v1/lessons/ferrets', { refuse: { status: 404, code: 'not_found', message: 'no such route' } });
    mounted = await mount(panel(daemon));
    const root = mounted.container;
    const again = () => root.querySelector<HTMLButtonElement>('[data-lessons-again]');
    await waitFor(() => again() !== null, 'the way to look again');
    expect(passiveSwitch(root).disabled).toBe(true);
    expect(textOf(root)).not.toContain('Off');
    expect(textOf(root)).toContain('Could not read it');
    const late = Promise.withResolvers<{ refuse: { status: number; code: string; message: string } }>();
    daemon.once('GET /v1/lessons/ferrets', () => late.promise);
    await click(must(again(), 'Try again'));
    // While it reads the button stays and says that it works.
    expect([again()?.getAttribute('aria-busy'), passiveSwitch(root).disabled]).toEqual(['true', true]);
    late.resolve({ refuse: { status: 503, code: 'busy', message: 'not now' } });
    await waitFor(() => again()?.getAttribute('aria-busy') !== 'true', 'the button to be free again');
    expect([textOf(root).includes('not now'), passiveSwitch(root).disabled]).toEqual([false, true]);
    await click(must(again(), 'Try again'));
    await waitFor(() => !passiveSwitch(root).disabled, 'the switch to be known');
    expect(again()).toBeNull();
  });
});
