/**
 * Settings › Updates: how this daemon was installed, whether it is behind, and the update. The same view `fy update`
 * prints, so a terminal and a phone cannot disagree. Turning on automatic installs is a loosening the owner confirms:
 * the daemon answers `202` with the sentence and the switch stays off until then.
 */

import {
  Badge,
  type BuildStanding,
  Button,
  daemonOfClient,
  SettingGroup,
  SettingRow,
  SettingSwitch,
  UpdateNow,
  type UpdateDoorHold,
  useAppBuildStanding,
  useAppVersion,
  useUpdateDoor,
  viewerTime,
} from '@ferretry/app';
import { Loading, WaitsForYourOk } from '@ferretry/app/ui';
import type { AppComponent, PluginClient, SettingsProps } from '@ferretry/kernel/manifest';
import { RESTART_AND_FERRETS } from '@ferretry/std';
import { type ReactNode, useEffect, useState } from 'react';
import {
  type DaemonUpdateSettingsHeld,
  type DaemonUpdateView,
  DaemonUpdateViewSchema,
  describeInstallMethod,
  isNoReleaseYet,
  knownLatestRelease,
} from '../../contract/index.ts';
import {
  appStanding,
  appStandingWords,
  headlineSentence,
  refusalSentence,
  updateOffer,
  updateRequest,
} from '../lib/behind.ts';
import { cameOut, type SaidBuild } from '../lib/build-words.ts';
import { bundledPublicVersions } from '../lib/public-versions.ts';
import { pollUpdateStatus } from '../lib/poll-status.ts';
import { OlderCopies } from './older-copies.tsx';

export const createSettings = (client: PluginClient): AppComponent<SettingsProps> =>
  function UpdatesSettings() {
    const appVersion = useAppVersion();
    const standing = useAppBuildStanding();
    const door = useUpdateDoor(client);
    const [view, setView] = useState<DaemonUpdateView | null>(null);
    const [note, setNote] = useState<string | null>(null);
    const [readError, setReadError] = useState<string | null>(null);
    useEffect(
      () =>
        pollUpdateStatus({
          read: async () => DaemonUpdateViewSchema.parse(await client.call('GET /v1/daemon/update')),
          view: next => {
            setView(next);
            setReadError(null);
          },
          failed: cause => setReadError(cause instanceof Error ? cause.message : 'The update state could not be read.'),
          later: (work, milliseconds) => {
            const timer = setTimeout(work, milliseconds);
            return () => clearTimeout(timer);
          },
        }),
      [],
    );

    const start = async (target: string, when: 'now' | 'when-idle'): Promise<void> => {
      setNote(null);
      try {
        setView(
          DaemonUpdateViewSchema.parse(
            await client.call('POST /v1/daemon/update', { body: updateRequest(target, when) }),
          ),
        );
      } catch (cause) {
        const code = (cause as { code?: string }).code;
        setNote(refusalSentence(code, cause instanceof Error ? cause.message : 'The update could not start.'));
      }
    };
    const setAutoInstall = async (autoInstall: boolean): Promise<void> => {
      setNote(null);
      try {
        const answer = await client.call<DaemonUpdateView | DaemonUpdateSettingsHeld>(
          'PATCH /v1/daemon/update/settings',
          { body: { autoInstall } },
        );
        if ('held' in answer) {
          setView(DaemonUpdateViewSchema.parse(answer.view));
          // What waits is decided in the Requests window: the line under the page opens it; nothing is said as done.
        } else setView(DaemonUpdateViewSchema.parse(answer));
      } catch (cause) {
        setNote(cause instanceof Error ? cause.message : 'The setting could not be changed.');
      }
    };

    if (view === null) return <UpdatesWaiting door={door} readError={readError} />;
    return (
      <>
        <UpdatesView
          view={view}
          appVersion={appVersion}
          standing={standing}
          appBuild={bundledPublicVersions()[0]}
          door={door}
          note={note}
          readError={readError}
          copies={view.previewBehind === undefined ? null : <OlderCopies client={client} />}
          onStart={(target, when) => void start(target, when)}
          onAutoInstall={next => void setAutoInstall(next)}
        />
        <WaitsForYourOk daemon={daemonOfClient(client)} file="updates.yaml" />
      </>
    );
  };

/**
 * What stands where the page cannot be read yet: on a computer that waits for this device's unlock (or a passkey it never made) the read
 * is held, and the page must not say "Reading…" for ever with nothing to press. The update door is given then (`unlockExempt`, the owner,
 * 2026-12-26: "no passkey for an update"), so when it says it can press and a newer version is there, the one press is drawn alone; when
 * it says there is none (also right after an update, when the page was built again) one line says so. A door that cannot press, and no
 * door add nothing: the page waits as before.
 */
export function UpdatesWaiting({
  door,
  readError,
}: {
  readonly door: UpdateDoorHold | undefined;
  readonly readError: string | null;
}) {
  const shown = door?.view;
  const under = shown !== undefined && !['looking', 'closed', 'open'].includes(shown.phase);
  const press = door !== undefined && shown?.door?.can === 'press' && (shown.door.behind === true || under);
  // After an update the page is built again (the computer restarted) and starts from nothing: the door's own answer says it is done.
  const current = shown?.door?.can === 'press' && shown.door.behind === false && !under;
  const unknown = shown?.door?.can === 'press' && shown.door.behind === null && !under;
  return (
    <>
      {press ? (
        <section aria-label="Updates" data-updates-waiting-press="">
          <UpdateNow hold={door} />
        </section>
      ) : null}
      {readError !== null ? (
        <p role="status">{readError}</p>
      ) : press ? null : current ? (
        <p role="status" data-updates-waiting-current="">
          This computer has the newest version.
        </p>
      ) : unknown ? (
        <p role="status">Could not see yet whether a newer version is there.</p>
      ) : (
        <Loading kind="page" label="Reading the update state…" />
      )}
    </>
  );
}

export interface UpdatesViewProps {
  readonly view: DaemonUpdateView;
  /** The build this browser runs; `undefined` where the page cannot say. */
  readonly appVersion?: string | undefined;
  /** How that build stands against this machine, by the stop page's own compare; `undefined` where the page cannot say. */
  readonly standing?: BuildStanding | undefined;
  /** The public version this browser runs; `undefined` in a release and where the page cannot say. */
  readonly appBuild?: SaidBuild | undefined;
  /** The one press of a computer on the rolling preview. */
  readonly door?: UpdateDoorHold | undefined;
  readonly note: string | null;
  readonly readError: string | null;
  /** The row of the copies the updates left; only an install that follows the preview makes them. */
  readonly copies?: ReactNode;
  readonly onStart: (target: string, when: 'now' | 'when-idle') => void;
  readonly onAutoInstall: (next: boolean) => void;
}

/** The status badge beside the version: behind, up to date, or honestly unknown. */
function statusBadge(view: DaemonUpdateView): { readonly tone: 'ok' | 'warn' | 'pend'; readonly text: string } {
  if (view.available || view.previewBehind === true) return { tone: 'warn', text: 'Update available' };
  if (view.previewBehind !== undefined)
    return view.previewBehind === null ? { tone: 'pend', text: 'Not checked' } : { tone: 'ok', text: 'Up to date' };
  if (view.check.state === 'ok') return { tone: 'ok', text: 'Up to date' };
  if (isNoReleaseYet(view)) return { tone: 'pend', text: 'No release yet' };
  return { tone: 'pend', text: view.check.state === 'never' ? 'Not checked' : 'Check failed' };
}

/** Under a version: when it came out and the release number it goes by, where its own number stands beside them. */
function versionHint(version: string | undefined, build: SaidBuild | undefined, rest: string): string {
  const kept = build?.number === undefined || version === undefined ? undefined : `A test build of ${version}.`;
  return [cameOut(build), kept, rest].filter(part => part !== undefined).join(' ');
}

/** When the last check ran, in the reader's own clock; a daemon that has never checked says so. */
function lastCheckedWords(view: DaemonUpdateView): string {
  const { check } = view;
  if (check.state === 'never') return 'Not checked yet';
  const stamp = viewerTime(check.checkedAt);
  // "No release yet" is an answer, not a failure: the time stands alone.
  return check.state === 'failed' && !isNoReleaseYet(view) ? `${stamp} — the check failed` : stamp;
}

/** Settings › Updates, drawn from the daemon's own view: what runs, how it was installed, what is newer, and the switch. */
export function UpdatesView({
  view,
  appVersion,
  standing,
  appBuild,
  door,
  note,
  readError,
  copies,
  onStart,
  onAutoInstall,
}: UpdatesViewProps) {
  // The rolling preview has no releases to list and never installs one by itself: a person presses.
  const preview = view.previewBehind !== undefined;
  const offer = updateOffer(view);
  const badge = statusBadge(view);
  const latest = knownLatestRelease(view.check);
  const said = preview ? door?.view.door : undefined;
  const app = appStandingWords(appStanding(appVersion, view.current, standing));
  return (
    <section
      aria-label="Updates"
      className="flex min-w-0 flex-col [&_[data-setting-hint]]:overflow-visible [&_[data-setting-hint]]:whitespace-normal [&_[data-setting-hint]]:[text-overflow:clip]"
    >
      <SettingGroup label="This machine">
        <SettingRow
          name="Version"
          hint={versionHint(view.current, said?.runs, `Installed via ${describeInstallMethod(view.method)}`)}
          control={() => <span className="text-ui font-semibold text-fg">{said?.runs?.number ?? view.current}</span>}
        />
        <SettingRow
          name="Status"
          hint={headlineSentence(view)}
          control={() => <Badge tone={badge.tone}>{badge.text}</Badge>}
        />
        {said?.behind === true && said.newest !== undefined ? (
          <SettingRow
            name="Newest version"
            hint={cameOut(said.newest)}
            control={() => (
              <span className="text-ui font-semibold text-fg" data-updates-newest="">
                {said.newest?.number ?? 'A newer one'}
              </span>
            )}
          />
        ) : null}
        {/* Never checked: the badge and the sentence above already say so; "Unknown" and "Last checked: Not checked yet" would say it twice more. */}
        {preview || view.check.state === 'never' ? null : (
          <SettingRow
            name="Newest release"
            hint={`Last checked: ${lastCheckedWords(view)}`}
            control={() => (
              <span className="text-ui text-fg">
                {latest === undefined ? (isNoReleaseYet(view) ? 'None yet' : 'Unknown') : latest.version}
              </span>
            )}
          />
        )}
        {preview && door !== undefined && door.view.phase !== 'closed' ? (
          <SettingRow name="Update" wide control={() => null}>
            <div className="px-panel pb-3 text-ui">
              {door.view.door?.can === 'line' ? (
                <p className="m-0 text-ui text-muted">
                  This computer is updated by hand: run fy update on it, it says how.
                </p>
              ) : (
                <UpdateNow hold={door} />
              )}
            </div>
          </SettingRow>
        ) : null}
        {offer.kind === 'busy' ? <SettingRow name="Updating" hint={offer.sentence} /> : null}
        {offer.kind === 'update' ? (
          <SettingRow
            name={`Update to ${offer.target}`}
            hint={offer.midTurn > 0 ? `${offer.midTurn} mid-turn now. ${RESTART_AND_FERRETS}` : RESTART_AND_FERRETS}
            wide
            control={() => (
              <span className="flex min-w-0 max-w-full flex-wrap gap-2 max-md:[&>button]:w-full [&>button]:h-auto [&>button]:max-w-full [&>button]:whitespace-normal">
                <Button variant="primary" onClick={() => onStart(offer.target, 'now')}>
                  Update to {offer.target}
                </Button>
                <Button onClick={() => onStart(offer.target, 'when-idle')}>Update when no ferret is mid-turn</Button>
              </span>
            )}
          />
        ) : null}
        {offer.kind === 'steps' ? (
          <SettingRow name="To update" hint={offer.explanation}>
            <ol className="m-0 flex flex-col gap-1 px-panel pb-3 pl-8 text-cell text-fg">
              {offer.steps.map(step => (
                <li key={step.command}>
                  <code>{step.command}</code>
                  {step.note === undefined ? null : <span className="text-muted"> — {step.note}</span>}
                </li>
              ))}
            </ol>
          </SettingRow>
        ) : null}
        {view.job?.state === 'finished' ? <SettingRow name="Last update" hint={view.job.report.message} /> : null}
        {copies}
      </SettingGroup>
      <SettingGroup label="This app">
        <SettingRow
          name="Version"
          hint={versionHint(appVersion, appBuild, 'The build running in this browser')}
          control={() => (
            <span className="text-ui font-semibold text-fg">{appBuild?.number ?? appVersion ?? 'Unknown'}</span>
          )}
        />
        <SettingRow name="Match" hint={app.hint} control={() => <Badge tone={app.tone}>{app.text}</Badge>} />
      </SettingGroup>
      {preview ? null : (
        <SettingGroup label="Automatic updates">
          <SettingRow
            name="Install updates automatically"
            hint="Only when no ferret is mid-turn"
            control={labelId => (
              <SettingSwitch checked={view.autoInstall} labelledBy={labelId} onChange={onAutoInstall} />
            )}
          >
            {/* Said under the row, not behind an (i) at the far edge: the switch sits beside its name with no dead gap. */}
            <p className="m-0 pb-3 pl-panel pr-1 text-cell leading-base text-muted">
              {view.plan.kind === 'self'
                ? view.plan.rollback === 'automatic'
                  ? 'If the new version does not come up, the old one is put back, unless your stored data was changed or got new kinds of files during the update. Then the new one stays.'
                  : 'This install method keeps no previous version, so a failed update cannot be undone on its own.'
                : 'This install is updated by hand, so there is nothing to install automatically.'}
            </p>
          </SettingRow>
        </SettingGroup>
      )}
      {note === null ? null : (
        <p className="m-0 px-1 text-ui text-fg" role="status">
          {note}
        </p>
      )}
      {readError === null ? null : (
        <p className="m-0 px-1 text-ui text-fg" role="status">
          {readError}
        </p>
      )}
    </section>
  );
}
