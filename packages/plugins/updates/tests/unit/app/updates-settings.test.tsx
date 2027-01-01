import { describe, expect, test } from 'bun:test';
import type { BuildStanding, UpdateDoorHold } from '@ferretry/app';
import { renderToStaticMarkup } from 'react-dom/server';
import { DaemonUpdateViewSchema, planUpdate } from '../../../contract/index.ts';
import { UpdatesView, UpdatesWaiting } from '../../../app/views/updates-settings.tsx';

const LATEST = { version: '4.29.0', url: 'https://github.com/kirinnee/ferretry/releases/tag/v4.29.0' };
const standalone = { kind: 'standalone', directory: '/opt/ferretry' } as const;

const view = (overrides: Record<string, unknown> = {}) =>
  DaemonUpdateViewSchema.parse({
    current: '4.28.0',
    method: standalone,
    plan: planUpdate(standalone, { product: 'ferretry', clientName: 'fy' }),
    check: { state: 'ok', checkedAt: '2026-10-18T09:00:00.000Z', latest: LATEST },
    available: true,
    midTurn: 0,
    autoInstall: false,
    job: null,
    ...overrides,
  });

const html = (overrides: Record<string, unknown> = {}, note: string | null = null) =>
  renderToStaticMarkup(
    <UpdatesView view={view(overrides)} note={note} readError={null} onStart={() => {}} onAutoInstall={() => {}} />,
  );

describe('Settings › Updates', () => {
  test('says what runs, how it was installed, whether it is behind, and when it last checked', () => {
    const markup = html();
    expect(markup).toContain('4.28.0');
    expect(markup).toContain('Installed via standalone binary in /opt/ferretry');
    expect(markup).toContain('Update available');
    expect(markup).toContain('This daemon is behind: 4.28.0 runs, 4.29.0 is out.');
    expect(markup).toContain('Last checked:');
    expect(markup).toContain('4.29.0');
  });
  test('offers the update, now or when no ferret is mid-turn, only when one exists', () => {
    expect(html()).toContain('Update when no ferret is mid-turn');
    const current = html({ available: false });
    expect(current).toContain('Up to date');
    expect(current).not.toContain('Update when no ferret is mid-turn');
  });
  test('the automatic-install choice is a switch that says where it stands, and carries the rollback note', () => {
    const off = html();
    expect(off).toContain('role="switch"');
    expect(off).toContain('aria-checked="false"');
    expect(html({ autoInstall: true })).toContain('aria-checked="true"');
  });
  test('a daemon that has never checked says so, and a refusal note is shown', () => {
    const markup = html({ available: false, check: { state: 'never' } }, 'Waiting for your confirmation: x.');
    expect(markup).toContain('Not checked');
    // Said once (the badge and the sentence), not again as "Last checked: Not checked yet" and a newest release of "Unknown".
    expect(markup).toContain('This computer has not looked for a newer version yet.');
    expect(markup).not.toContain('Not checked yet');
    expect(markup).not.toContain('Newest release');
    expect(markup).toContain('Waiting for your confirmation: x.');
  });
});

describe('Settings › Updates › no release yet', () => {
  const none = (extra: Record<string, unknown> = {}) =>
    html({
      current: '5.0.0',
      available: false,
      check: {
        state: 'failed',
        checkedAt: '2026-10-18T09:00:00.000Z',
        reason: 'No 5.x release found yet. This looks like a test build.',
        ...extra,
      },
    });
  test('the status hint is the sentence, the badge says No release yet, the newest is None yet, no "check failed"', () => {
    const markup = none();
    expect(markup).toContain('No 5.x release found yet. This looks like a test build.');
    expect(markup).toContain('No release yet');
    expect(markup).toContain('None yet');
    expect(markup).not.toContain('Check failed');
    expect(markup).not.toContain('the check failed');
    expect(markup).not.toContain('Newest release</span>Unknown');
  });
  test('a real failure keeps its words', () => {
    const markup = html({
      available: false,
      check: { state: 'failed', checkedAt: '2026-10-18T09:00:00.000Z', reason: 'GitHub answered 403' },
    });
    expect(markup).toContain('Check failed');
    expect(markup).toContain('the check failed');
    expect(markup).toContain('Unknown');
  });
  test('with an earlier good answer everything stays as it was', () => {
    const markup = none({ lastKnown: { checkedAt: '2026-10-17T09:00:00.000Z', latest: LATEST } });
    expect(markup).toContain('Check failed');
    expect(markup).not.toContain('No release yet');
  });
});

describe('Settings › Updates › This app', () => {
  const stamped = (remedy: BuildStanding['remedy'], unstamped = false): BuildStanding => ({ remedy, unstamped });
  const withApp = (
    appVersion: string | undefined,
    standing: BuildStanding | undefined,
    overrides: Record<string, unknown> = {},
  ) =>
    renderToStaticMarkup(
      <UpdatesView
        view={view(overrides)}
        appVersion={appVersion}
        standing={standing}
        note={null}
        readError={null}
        onStart={() => {}}
        onAutoInstall={() => {}}
      />,
    );

  test('says which build this browser runs and that it matches the machine', () => {
    const markup = withApp('4.28.0', stamped('same-build'));
    expect(markup).toContain('This app');
    expect(markup).toContain('The build running in this browser');
    expect(markup).toContain('Matches this machine');
  });
  test('says the machine is behind this app, and the app is behind the machine, in their own words', () => {
    expect(withApp('4.30.0', stamped('update-daemon'))).toContain('Newer than this machine');
    expect(withApp('4.27.0', stamped('reload-app'))).toContain('Older than this machine');
  });
  test('the SAME version is told apart by the build stamp, as the stop page does (not "Matches")', () => {
    // The machine runs 4.28.0 too; the app was built later (or earlier), so the compare says so.
    expect(withApp('4.28.0', stamped('update-daemon'))).toContain('Newer than this machine');
    expect(withApp('4.28.0', stamped('reload-app'))).toContain('Older than this machine');
    expect(withApp('4.28.0', stamped('update-daemon'))).not.toContain('Matches this machine');
  });
  test('two builds with no stamp on either side and one version still read as matching', () => {
    expect(withApp('4.28.0', stamped('reload-app', true))).toContain('Matches this machine');
  });
  test('says it does not know when the build or the comparison is unknown', () => {
    expect(withApp(undefined, stamped('same-build'))).toContain('Unknown');
    expect(withApp('not-a-version', stamped('reload-app'))).toContain('Cannot compare');
    expect(withApp('4.28.0', undefined)).toContain('Cannot compare');
  });
});

describe('Settings › Updates › the public versions of the test build', () => {
  const hold = (behind: boolean) =>
    ({
      press: () => {},
      view: {
        door: {
          door: 1,
          can: 'press',
          way: 'installer',
          behind,
          running: false,
          last: null,
          runs: { number: '69.12', at: '2026-12-31T20:00:00.000Z' },
          newest: { number: behind ? '69.13' : '69.12', at: '2027-01-01T20:00:00.000Z' },
        },
        phase: 'open',
        down: false,
        slow: false,
        ours: false,
        note: undefined,
      },
    }) as UpdateDoorHold;
  const shown = (behind: boolean, follows = true) =>
    renderToStaticMarkup(
      <UpdatesView
        view={view({
          current: '5.0.0',
          available: false,
          check: { state: 'never' },
          ...(follows ? { previewBehind: behind } : {}),
        })}
        appVersion="5.0.0"
        appBuild={{ number: '69.14', at: '2027-01-02T20:00:00.000Z' }}
        door={hold(behind)}
        note={null}
        readError={null}
        onStart={() => {}}
        onAutoInstall={() => {}}
      />,
    );
  test('the one that runs, the one that waits and this app, each by its number and when it was made', () => {
    const markup = shown(true);
    expect(markup).toContain('>69.12<');
    expect(markup).toContain('data-updates-newest="">69.13<');
    expect(markup).toContain('>69.14<');
    expect(new Set(markup.match(/Made [^.]+\./gu)).size).toBe(3);
    expect(markup).toContain('A test build of 5.0.0. Installed via');
  });
  test('nothing waits: no second version is named', () => {
    expect(shown(false)).not.toContain('Newest version');
  });
  test('a computer that does not follow the test build goes by its release number', () => {
    const markup = shown(true, false);
    expect(markup).toContain('>5.0.0<');
    expect(markup).not.toContain('69.12');
  });
});

describe('Settings › Updates › while the page cannot be read yet (a locked browser, or one that never made a passkey)', () => {
  const door = (can: 'press' | 'line', behind: boolean | null, phase: UpdateDoorHold['view']['phase'] = 'open') =>
    ({
      press: () => {},
      view: {
        door: { door: 1, can, way: 'installer', behind, running: false, last: null },
        phase,
        down: false,
        slow: false,
        note: undefined,
      },
    }) as UpdateDoorHold;
  const waiting = (hold: UpdateDoorHold | undefined, readError: string | null = null) =>
    renderToStaticMarkup(<UpdatesWaiting door={hold} readError={readError} />);

  test('behind: the one press stands in place of "Reading…" for ever, and nothing else of the page is drawn', () => {
    const markup = waiting(door('press', true));
    expect(markup).toContain('Update now');
    expect(markup).toContain('data-updates-waiting-press');
    expect(markup).not.toContain('Reading the update state');
    expect(markup).not.toContain('Installed via');
  });
  test('behind, and the read was refused in words: the words stay and the press is there too', () => {
    const markup = waiting(door('press', true), 'This machine is locked.');
    expect(markup).toContain('This machine is locked.');
    expect(markup).toContain('Update now');
  });
  test('a press under way stays drawn, though the computer is no longer behind', () => {
    expect(waiting(door('press', false, 'updating'))).toContain('Updating…');
  });
  test('up to date (also right after an update): one line says so, not "Reading…" for ever, and there is no button', () => {
    const markup = waiting(door('press', false));
    expect(markup).toContain('This computer has the newest version.');
    expect(markup).not.toContain('Reading the update state');
    expect(markup).not.toContain('Update now');
  });
  test('a door that cannot say whether a newer version is there: one line says so, and there is no button', () => {
    const markup = waiting(door('press', null));
    expect(markup).toContain('Could not see yet whether a newer version is there.');
    expect(markup).not.toContain('Reading the update state');
    expect(markup).not.toContain('Update now');
  });
  test('a door that cannot press, no door, an unknown answer and a door still being asked add nothing: the page waits as before', () => {
    for (const hold of [
      door('line', true),
      undefined,
      { ...door('press', true), view: { ...door('press', true).view, phase: 'looking' as const, door: undefined } },
    ]) {
      const markup = waiting(hold);
      expect(markup).toContain('Reading the update state');
      expect(markup).not.toContain('Update now');
      expect(markup).not.toContain('data-updates-waiting-press');
    }
  });
});
