/**
 * NEW MACHINE SETUP › "Voice on this machine" (a daemon step: it is asked once for EACH machine, because the speech engine and
 * the reply voice live on the machine, while the first-run "Voice" step configures this browser once).
 *
 * B5-23 and B5-26 (owner: "can the voice mode be setup too?", "make sure its at least default and setup on onboarding a new
 * machine!"). Voice mode listens on the MACHINE only (r11 S3), and Talk starts the speech install itself the first time; this step is where the person does it ahead of time and makes it better:
 *
 *   - the speech engine on the machine: pick, install, and watch the download's progress;
 *   - the reply voice: this machine's (Kokoro, installed here with progress), the phone's own voice, or ElevenLabs;
 *   - a test of each: "Talk to test" (10 s) and "Hear it", so the person hears what they chose before moving on.
 *
 * It is Settings › Voice › Voice mode drawn inside the step (`voice-mode-setup.tsx`, one implementation), so nothing here can
 * disagree with Settings. It is OPTIONAL and says so: the footer's primary is "Next" and its quiet action is "Skip for now", which moves on
 * leaving everything as it is, and the step's own Back and Later stay in the frame. Nothing here is saved by Next: each press is
 * the machine's own install or setting, or this device's own choice.
 */
import type { StepHost } from '@ferretry/kernel/contract';
import { type ComponentProps, useEffect } from 'react';
import type { DaemonConnection } from '../../shell-voice.ts';
import { VoiceModeSetup } from './voice-mode-setup.tsx';
import { useStepReady } from './use-step-ready.ts';
import './voice-step.css';

/** What the step says first: voice mode listens on this machine, and this is how to set it up ahead of time. */
export const MACHINE_VOICE_LINE =
  'Talk to a ferret out loud. Voice mode listens on this machine: install its speech here, or Talk will start the install the first time. Pick a reply voice too, or skip.';

type SetupProps = ComponentProps<typeof VoiceModeSetup>;

export interface MachineVoiceStepProps {
  readonly connection: DaemonConnection;
  readonly step?: StepHost | undefined;
  /** A suite's own machine and sockets; the page uses the shell's client and the real microphone. */
  readonly createClient?: SetupProps['createClient'];
  readonly talk?: SetupProps['talk'];
  readonly hear?: SetupProps['hear'];
}

export function MachineVoiceStep({ connection, step, createClient, talk, hear }: MachineVoiceStepProps) {
  useStepReady(step);
  // The footer's primary answers the step and its quiet action skips it; neither waits for an install (the machine downloads on
  // its own), and the frame's own Later stays.
  useEffect(() => {
    step?.act?.({
      label: 'Next',
      // The host's own moves: Next records `done` and goes on; skip records `skipped` and goes on (neither waits for an install).
      onClick: () => step.next(),
      quiet: { label: 'Skip for now', onClick: () => step.skip('not-needed') },
    });
    return () => step?.act?.(null);
  }, [step]);
  return (
    <section className="fy-voice-step" aria-label="Voice on this machine" data-voice-machine-step="">
      <p className="fy-voice-step-line">{MACHINE_VOICE_LINE}</p>
      <VoiceModeSetup
        bare
        connection={connection}
        {...(createClient === undefined ? {} : { createClient })}
        talk={talk}
        hear={hear}
      />
    </section>
  );
}
