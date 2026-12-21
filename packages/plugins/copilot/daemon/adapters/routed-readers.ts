import type { FerretId, KernelPorts } from '@ferretry/kernel/contract';
import type { Harness, TailFileHarness } from '@ferretry/core-ferrets/contract';
import { acpHarnessReaders, acpTailFile, type AcpApi } from '@ferretry/plugin-acp/contract';
import { COPILOT_SESSIONS } from '../../contract/index.ts';
import type { sessionStore } from './session-store.ts';

/**
 * The readers of a ferret's own route. A pane ferret's launch bound a session in this plugin's state, so what Copilot wrote to that
 * session's `events.jsonl` is its conversation: those are the readers it always had. A ferret with no binding runs on the ACP
 * runner (a pane launch always binds first), so its conversation is the runner's own record and its reply draft the runner's
 * memory. With no ACP runner on this daemon every ferret reads as a pane ferret, as before.
 */
export function routedReaders(
  kernel: Pick<KernelPorts, 'state' | 'redaction' | 'clock'>,
  sessions: ReturnType<typeof sessionStore>,
  acp: () => AcpApi | undefined,
): Pick<Harness, 'replyDraft' | 'transcript' | 'usage'> & TailFileHarness {
  const acpReaders = acpHarnessReaders(kernel, acp);
  const onAcp = async (ferret: FerretId): Promise<boolean> => {
    if (acp() === undefined) return false;
    const bound = await kernel.state.read(COPILOT_SESSIONS, ferret);
    return !(bound.ok && bound.value !== undefined);
  };
  return {
    // The file the Tail's roster reads, by the ferret's own route and never both: the runner's record over ACP, the session's own
    // events in a pane. NOT `transcriptStamp`: that would also hand today's live readout (turn watch, live activity,
    // transcript-changed) a file it does not read for Copilot.
    async tailFile(ferret) {
      if (await onAcp(ferret)) return await acpTailFile(acp(), ferret);
      const stamp = await sessions.stamp(ferret);
      return stamp === undefined ? undefined : { file: stamp.file };
    },
    async replyDraft(ferret) {
      return (await onAcp(ferret)) ? acp()?.draft(ferret) : await sessions.draft(ferret);
    },
    transcript: {
      async read(ferret, after, limit) {
        return await ((await onAcp(ferret)) ? acpReaders.transcript : sessions.transcript).read(ferret, after, limit);
      },
      async find(ferret, id) {
        return await ((await onAcp(ferret)) ? acpReaders.transcript : sessions.transcript).find(ferret, id);
      },
      async *follow(ferret, signal) {
        yield* ((await onAcp(ferret)) ? acpReaders.transcript : sessions.transcript).follow(ferret, signal);
      },
    },
    usage: {
      async turns(ferret, since) {
        return await ((await onAcp(ferret)) ? acpReaders.usage : sessions.usage).turns(ferret, since);
      },
    },
  };
}
