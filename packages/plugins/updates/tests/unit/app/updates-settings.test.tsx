import { describe, expect, test } from 'bun:test';
import type { BuildStanding } from '@ferretry/app';
import { renderToStaticMarkup } from 'react-dom/server';
import { DaemonUpdateViewSchema, planUpdate } from '../../../contract/index.ts';
import { UpdatesView } from '../../../app/views/updates-settings.tsx';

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
    <UpdatesView
      view={view(overrides)}
      note={note}
      readError={null}
      onStart={() => {}}
      onAutoInstall={() => {}}
      onRemoveOldCopies={() => {}}
    />,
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
    expect(markup).toContain('Not checked yet');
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

describe('Settings › Updates › Copies of your data', () => {
  test('on a preview: the switch shows what is in effect, and says what stays', () => {
    const markup = html({ previewBehind: false, removeOldCopies: true });
    expect(markup).toContain('Delete old copies after an update');
    expect(markup).toContain('The newest 3 stay, and one at least a day old');
    expect(markup).toContain('Copies from before this setting existed are never deleted.');
    expect(markup).toContain('aria-checked="true"');
  });
  test('a release makes no copies, so there is no such switch', () => {
    expect(html({ removeOldCopies: true })).not.toContain('Copies of your data');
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
        onRemoveOldCopies={() => {}}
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
