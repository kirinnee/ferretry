/**
 * NEW MACHINE SETUP › "Install speech now?": ONE question about this machine's speech (Voice mode listens on the MACHINE).
 * Everything else voice mode can do (the reply voice, ElevenLabs, tests, pauses, sounds) keeps its default and lives in
 * Settings › Voice, one link away ("More voice settings").
 *
 *   - Two choices: "Install speech now" or "Not now" (the default). NOTHING downloads until Next is pressed on "Install
 *     speech now": the pick only registers what Next runs (`host.commit`, contract rule 8), exactly one install call.
 *   - What the machine says decides what is drawn, never an empty page:
 *       loading            three placeholder rows and "Asking this machine…" while the first answer is awaited
 *       could not answer   one line with Try again; the page can still be left with Next ("Not now" is the default)
 *       not installed      the question, with the size, the memory and where the voice goes, said in full
 *       download running   the machine's own progress, read each second; Next goes on and the download goes on there
 *       already installed  "Speech is installed on <machine>." and where the voice goes; nothing to ask
 *   - The reply voice and ElevenLabs are NOT asked here: ElevenLabs's cost is shown in Settings before its first paid use.
 */
import type { StepHost } from '@ferretry/kernel/contract';
import { ChoiceList, daemonSettingsHref, useOptionalRouter } from '@ferretry/app';
import { type MouseEvent, useCallback, useEffect, useRef, useState } from 'react';
import type { VoiceEngineView } from '../../../contract/engine.ts';
import type { DaemonConnection } from '../../shell-voice.ts';
import { useDaemonClient } from '../../lib/voice-store.tsx';
import { useInstallPoll } from '../settings/use-install-poll.ts';
import { installVoiceEngine, readVoiceEngine, type VoiceEngineClient } from '../settings/voice-engine-api.ts';
import { megabytes, speechPrivacySentence, speechSizeSentence } from './machine-voice-words.ts';

/** What the step says over the page: the question, and one line about what voice mode is. */
export const MACHINE_VOICE_TITLE = 'Install speech now?';
export const MACHINE_VOICE_LINE = 'Voice mode listens and replies hands-free.';

const COULD_NOT_ANSWER = 'This machine did not answer, so speech cannot be installed from here yet.';

type Read =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ready'; readonly view: VoiceEngineView };

export interface MachineVoiceStepProps {
  readonly connection: DaemonConnection;
  readonly step?: StepHost | undefined;
  /** A suite's own machine; the page uses the shell's client. */
  readonly createClient?: ReturnType<typeof useDaemonClient> | undefined;
}

export function MachineVoiceStep({ connection, step, createClient }: MachineVoiceStepProps) {
  const shellClient = useDaemonClient();
  const make = createClient ?? shellClient;
  const [read, setRead] = useState<Read>({ kind: 'loading' });
  const [pick, setPick] = useState<'now' | 'later'>('later');
  const client = useRef<VoiceEngineClient | null>(null);
  const [live, setLive] = useState<VoiceEngineClient | null>(null);
  // The host is read through a ref so a shell that hands a new host object each render never re-reads the machine.
  const host = useRef(step);
  host.current = step;

  const load = useCallback(() => {
    setRead({ kind: 'loading' });
    void Promise.resolve(make(connection))
      .then(async made => {
        client.current = made;
        setLive(made);
        setRead({ kind: 'ready', view: await readVoiceEngine(made) });
      })
      .catch(() => setRead({ kind: 'failed' }));
  }, [connection, make]);
  useEffect(load, [load]);
  // The page is drawn at once, loading included (it has its own placeholder), so the frame's cover lifts on arrival.
  useEffect(() => {
    host.current?.ready();
  }, []);

  const view = read.kind === 'ready' ? read.view : null;
  const asking = view !== null && (view.state === 'not_installed' || view.state === 'failed');
  const poll = useInstallPoll({
    client: live,
    installing: view?.state === 'installing',
    read: readVoiceEngine,
    apply: next => setRead({ kind: 'ready', view: next }),
  });

  useEffect(() => {
    host.current?.say?.({ title: MACHINE_VOICE_TITLE, line: MACHINE_VOICE_LINE });
    return () => host.current?.say?.(null);
  }, []);
  // The pick only REGISTERS what Next does; no click, key or retry downloads anything by itself.
  useEffect(() => {
    host.current?.commit(
      asking && pick === 'now'
        ? async () => {
            if (client.current === null) throw new Error('This machine is not reachable, so speech was not installed.');
            await installVoiceEngine(client.current);
          }
        : null,
    );
  }, [asking, pick]);

  const router = useOptionalRouter();
  const settingsHref = daemonSettingsHref(connection.daemonId, 'voice');
  const toSettings = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (router === null || event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    router.navigate(settingsHref);
  };

  return (
    <div
      className="flex min-w-0 flex-col gap-3"
      data-voice-machine-step=""
      data-voice-machine-state={view?.state ?? read.kind}
    >
      {read.kind === 'loading' ? (
        <>
          <ChoiceList
            mode="one"
            label={MACHINE_VOICE_TITLE}
            value={null}
            onChange={() => undefined}
            state="loading"
            groups={groupsFor(null)}
          />
          <p className="m-0 text-cell text-muted" role="status" data-voice-machine-loading="">
            Asking this machine…
          </p>
        </>
      ) : null}
      {read.kind === 'failed' ? (
        <ChoiceList
          mode="one"
          label={MACHINE_VOICE_TITLE}
          value={null}
          onChange={() => undefined}
          state="error"
          error={{ words: COULD_NOT_ANSWER, retry: load }}
          groups={groupsFor(null)}
        />
      ) : null}
      {view !== null && asking ? (
        <>
          {view.state === 'failed' && view.failure !== undefined ? (
            <p className="m-0 text-cell text-warn" role="alert" data-voice-machine-failure="">
              {view.failure.sentence}
            </p>
          ) : null}
          <ChoiceList
            mode="one"
            label={MACHINE_VOICE_TITLE}
            value={pick}
            onChange={next => setPick(next === 'now' ? 'now' : 'later')}
            groups={groupsFor(view)}
          />
          <p className="m-0 text-cell text-muted" data-voice-machine-privacy="">
            {speechPrivacySentence(view.machine)}
          </p>
          <p className="m-0 text-cell text-muted" data-voice-machine-size="">
            {speechSizeSentence(view)}
          </p>
        </>
      ) : null}
      {view?.state === 'installing' ? (
        <>
          <p className="m-0 text-body font-semibold text-fg" data-voice-machine-installing="">
            {poll.lost
              ? `Lost touch with ${view.machine}. The download may still be going there.`
              : `Downloading to ${view.machine}: ${megabytes(view.doneBytes)} of ${megabytes(view.sizeBytes)}.`}
          </p>
          {poll.lost ? (
            <button
              type="button"
              className="kt-btn max-md:min-h-11 self-start"
              onClick={poll.recheck}
              data-voice-machine-recheck=""
            >
              Check again
            </button>
          ) : (
            <progress
              className="h-2 w-full"
              value={view.doneBytes}
              max={Math.max(view.sizeBytes, 1)}
              aria-label={`Speech download to ${view.machine}`}
            />
          )}
          <p className="m-0 text-cell text-muted">It carries on there while you finish setup.</p>
          <p className="m-0 text-cell text-muted" data-voice-machine-privacy="">
            {speechPrivacySentence(view.machine)}
          </p>
        </>
      ) : null}
      {view?.state === 'ready' ? (
        <>
          <p className="m-0 text-body font-semibold text-fg" data-voice-machine-installed="">
            Speech is installed on {view.machine}.
          </p>
          <p className="m-0 text-cell text-muted" data-voice-machine-privacy="">
            {speechPrivacySentence(view.machine)}
          </p>
        </>
      ) : null}
      <a
        href={settingsHref}
        onClick={toSettings}
        className="inline-flex min-h-11 items-center self-start text-cell"
        data-voice-machine-settings=""
      >
        More voice settings
      </a>
    </div>
  );
}

/** The two rows. The size is on the first row once the machine has said it. */
function groupsFor(view: VoiceEngineView | null) {
  return [
    {
      id: 'speech',
      label: 'Speech on this machine',
      options: [
        {
          id: 'now',
          title: 'Install speech now',
          value:
            view === null
              ? 'Starts once this machine answers.'
              : `${megabytes(view.sizeBytes)}, on ${view.machine}. It goes on while you finish setup.`,
          ...(view === null ? { disabled: true } : {}),
        },
        { id: 'later', title: 'Not now', value: 'The Talk button under any chat offers it the first time.' },
      ],
    },
  ] as const;
}
