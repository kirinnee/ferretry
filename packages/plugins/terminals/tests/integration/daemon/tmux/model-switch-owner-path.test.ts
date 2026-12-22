/**
 * THE OWNER'S PATH, END TO END (&F12488 finding 3): a composer model change → Ferrets' runtime control → Claude Code's
 * own `/model <id>` switch → the REAL tmux runner and delivery over a pane that answers the way Claude 2.1.353 does (a
 * "Switch model?" confirm in place of the composer) → answered Yes by the guarded write → the control reports SUCCESS.
 *
 * Nothing between the control and the pane is faked but the tmux server itself (the screen fixture is the one captured
 * for the answer's own tests); the control, Claude's switch, the seam's shapes, delivery's classification and the guarded
 * answer are the real ones.
 */
import { describe, expect, it } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import type { FerretHarness, FerretId, FerretView, RuntimeModelCatalog } from '@ferretry/core-ferrets/contract';
import {
  FerretRuntimeControl,
  type FerretRuntimeControlDeps,
} from '../../../../../../core/ferrets/daemon/lib/session/runtime-control/ferret-control.ts';
import {
  CLAUDE_VIEW,
  FakeSessionEffectLedger,
  NOW,
  RecordingSerial,
} from '../../../../../../core/ferrets/tests/unit/daemon/session/runtime-control/support.ts';
import { claudeRuntimeSwitchFor } from '../../../../../claude-code/daemon/lib/harness/runtime-switch.ts';
import { subject } from './runner-world.ts';

const FERRET = 's1' as FerretId;
const CONFIRM = join(import.meta.dir, '../../../fixtures/startup-dialogs/claude-2.1.353-model-switch.txt');

const SERVED: RuntimeModelCatalog = {
  harness: 'claude',
  source: 'wrapper-inventory',
  choices: [
    { value: 'claude-opus-5-5', label: 'Opus 5.5', fast: false, isDefault: true, reasoningEfforts: [] },
    { value: 'claude-sonnet-5-5', label: 'Sonnet 5.5', fast: false, reasoningEfforts: [] },
    { value: 'sonnet', label: 'Sonnet', fast: false, reasoningEfforts: [] },
  ],
};

const identity: Redaction = {
  read: async fn =>
    await fn({ lines: (lines: readonly string[]) => lines, text: (text: string) => text } as unknown as RedactionScope),
};

/** A ferret's seam over the REAL runner: what Ferrets' harness facade does, as plain Results. */
async function owner() {
  const world = subject({ redaction: identity });
  const confirm = (await readFile(CONFIRM, 'utf8')).trimEnd();
  const { server, runner, handle } = world;
  /** Claude's own behaviour: a typed /model on a cached conversation raises the confirm in the composer's place. */
  server.onSubmit = payload => {
    server.working = false;
    if (payload.startsWith('/model ')) {
      server.modalReplacesComposer = true;
      server.modal = confirm;
    }
  };
  const seam = {
    deliver: async (delivery: { readonly text: string }) => {
      try {
        return { ok: true as const, value: await runner.deliver(handle, delivery) };
      } catch {
        return { ok: false as const, error: { unconfirmed: true } };
      }
    },
    form: {
      capture: async () => ({ ok: true as const, value: (await runner.formCapture(handle))! }),
      answerModelSwitch: async (requested: string) => ({
        ok: true as const,
        value: await runner.answerModelSwitch(handle, requested),
      }),
    },
  } as unknown as FerretHarness;
  const journal: { event: string; data: Readonly<Record<string, unknown>> }[] = [];
  const effects = new FakeSessionEffectLedger();
  const deps: FerretRuntimeControlDeps = {
    resolve: async () => FERRET,
    seam: async () => seam,
    currentHandleOf: () => handle,
    runtimeSwitchOf: () => claudeRuntimeSwitchFor,
    // The ferret as every surface reads it: on the new model once the confirm is gone, on the old one while it stands.
    view: async () => {
      const switched = server.submitted.length > 0 && server.modal === undefined;
      return CLAUDE_VIEW({
        observedModel: switched ? 'claude-sonnet-5-5' : 'claude-opus-5-5',
      }) as unknown as FerretView;
    },
    journal: async (_id, event, data) => {
      journal.push({ event, data });
    },
    quarantine: async () => undefined,
    markFastSwitched: async () => undefined,
    effects: () => effects,
    stopHeld: async () => undefined,
    serial: new RecordingSerial(),
    holdFastOn: async () => undefined,
    served: async () => SERVED,
    clock: { now: () => NOW },
    sleeper: { sleep: async () => undefined },
    clientName: 'fy',
  };
  const enters = (): number => server.calls.filter(call => call[0] === 'send-keys' && call.at(-1) === 'Enter').length;
  return { control: new FerretRuntimeControl(deps), server, journal, enters };
}

describe('a composer model change reaches Claude and is reported done once the confirm is answered', () => {
  it('types /model, answers Yes for that model with one guarded Enter, and reports success on the new model', async () => {
    const { control, server, journal, enters } = await owner();

    const view = await control.control(undefined, 'alice', { action: 'model', model: 'claude-sonnet-5-5' }, 'req-1');

    expect(server.submitted).toEqual(['/model claude-sonnet-5-5']);
    // One Enter submitted the command, one answered the confirm — and nothing else was pressed.
    expect(enters()).toBe(2);
    expect(server.modal).toBeUndefined();
    expect(view.state.observedModel).toBe('claude-sonnet-5-5');
    expect(journal.map(entry => entry.event)).toContain('control.runtime_model');
    expect(journal.find(entry => entry.event === 'control.runtime_model')?.data).toMatchObject({
      requestedModel: 'claude-sonnet-5-5',
    });
  });

  it('answers nothing, and reports the switch as NOT done, while a confirm for ANOTHER model stands on the screen', async () => {
    const { control, server, enters } = await owner();
    const opus = (await readFile(CONFIRM, 'utf8')).trimEnd().replace('Sonnet 5.5', 'Opus 5.5');
    const raise = server.onSubmit!;
    server.onSubmit = payload => {
      raise(payload);
      server.modal = opus;
    };

    const failure = await control
      .control(undefined, 'alice', { action: 'model', model: 'claude-sonnet-5-5' }, 'req-2')
      .then(
        () => undefined,
        (error: unknown) => error as Error,
      );

    // The confirm for the OTHER model is left for a person: nothing was pressed, and the control does not say it is done.
    expect(failure?.message).toContain('a Switch model? confirm is waiting on the screen');
    expect(enters()).toBe(1);
    expect(server.modal).toBe(opus);
  });

  it('reports the same non-success, pressing nothing, when the confirm names the asked-for model in a form the proof does not equate (an alias id vs its display name)', async () => {
    const { control, server, enters } = await owner();

    // `sonnet` is a served alias; the screen draws the model as "Sonnet 5.5", which is not the same word.
    const failure = await control.control(undefined, 'alice', { action: 'model', model: 'sonnet' }, 'req-3').then(
      () => undefined,
      (error: unknown) => error as Error,
    );

    expect(failure?.message).toContain('a Switch model? confirm is waiting on the screen');
    expect(enters()).toBe(1);
    expect(server.modal).toContain('Sonnet 5.5');
  });
  it('reports a successful switch done and journals it when a quoted "Switch model?" line sits in the transcript above a ready composer', async () => {
    const { control, server, journal } = await owner();
    // No confirm is raised (the switch needs none), but an earlier message quoted the title in the visible transcript.
    server.onSubmit = () => {
      server.working = false;
    };
    server.transcript = 'the last frame\nSwitch model?\nan earlier reply quoting the title';

    const view = await control.control(undefined, 'alice', { action: 'model', model: 'claude-sonnet-5-5' }, 'req-4');

    expect(view.state.observedModel).toBe('claude-sonnet-5-5');
    expect(journal.map(entry => entry.event)).toContain('control.runtime_model');
  });
});
