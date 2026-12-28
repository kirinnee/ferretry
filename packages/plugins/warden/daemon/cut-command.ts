import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { milliseconds } from '@ferretry/std';
import { cutProgram, type CutCommand } from './lib/cut-command.ts';
import { maskedRedactor } from './lib/masked-redactor.ts';

export const CUT_COMMAND_READ_MS = 1000;

/** The widest a read of a ferret's own transcript may take to say whether it has work of its own open, for each ferret of a wave. */
export const OPEN_WORK_READ_MS = 2000;

/** Whether the ferret has work of its own open: only a proved `'none'` is silence, so a slow, failed or absent read is unknown. */
export async function readOpenWork(
  conversation: Pick<ConversationApi, 'openWork'>,
  kernel: Pick<KernelPorts, 'clock'>,
  id: string,
): Promise<'none' | 'open' | undefined> {
  let cancel: (() => void) | undefined;
  const timeout = new Promise<undefined>(resolve => {
    cancel = kernel.clock.after(milliseconds(OPEN_WORK_READ_MS), () => resolve(undefined));
  });
  const read = (async () => await conversation.openWork?.(id as FerretId))().catch(() => undefined);
  try {
    return await Promise.race([read, timeout]);
  } finally {
    cancel?.();
  }
}

/** Optional evidence must never hold a wave hostage, including its redaction read. */
export async function readCutProgram(
  conversation: Pick<ConversationApi, 'pendingToolUse'>,
  kernel: Pick<KernelPorts, 'clock' | 'redaction'>,
  id: string,
): Promise<CutCommand | undefined> {
  let cancel: (() => void) | undefined;
  const timeout = new Promise<undefined>(resolve => {
    cancel = kernel.clock.after(milliseconds(CUT_COMMAND_READ_MS), () => resolve(undefined));
  });
  const read = (async () => {
    const pending = await conversation.pendingToolUse?.(id as FerretId);
    const command = pending?.tool === 'Bash' ? pending.input.command : undefined;
    if (typeof command !== 'string') return undefined;
    return cutProgram(await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(command)));
  })().catch(() => undefined);
  try {
    return await Promise.race([read, timeout]);
  } finally {
    cancel?.();
  }
}
