import { createHash } from 'node:crypto';
import type { ConfigPort } from '@ferretry/kernel/contract';
import type { FerretId, FerretsApi, HarnessForm } from '@ferretry/core-ferrets/contract';
import { type DialogRule, WARDEN_DIALOG_RULES } from '../contract/dialog-rules.ts';
import type { BuiltInDialogRules } from './dialog-rules-source.ts';
import { type ClearFrame, type DialogClearPorts, dialogWordsOf, UNREADABLE } from './lib/index.ts';

/**
 * The rules in effect: the built-in ones the harness plugins provide, then the ones the owner taught
 * (`config/warden-dialogs.yaml`, the version in effect — a held or broken edit is not read). A built-in rule wins a tie,
 * so a taught rule never overrides one. A harness with no provider has no built-in rules.
 *
 * It also says WHICH of them are built-in. Provenance is the rule object itself, never its id: a rule the owner wrote that
 * reuses a built-in id is a different rule (the interactive gate's list is of built-in ones, `interactive-gate.ts`).
 */
export function dialogRuleSource(
  config: Pick<ConfigPort, 'file'>,
  builtIn: Pick<BuiltInDialogRules, 'rules'>,
): {
  readonly rules: () => Promise<readonly DialogRule[]>;
  readonly isBuiltIn: (rule: DialogRule) => boolean;
} {
  const provided = new WeakSet<DialogRule>();
  return {
    rules: async () => {
      const own = builtIn.rules();
      for (const rule of own) provided.add(rule);
      return [...own, ...(config.file(WARDEN_DIALOG_RULES)?.rules ?? [])];
    },
    isBuiltIn: rule => provided.has(rule),
  };
}

/** One read of a ferret's pane through its form seam, or `undefined` when it cannot be read. */
async function readFrame(seam: HarnessForm | undefined): Promise<ClearFrame | undefined> {
  const read = await seam?.capture().catch(() => undefined);
  return read?.ok === true
    ? {
        visible: read.value.visible,
        blocking: read.value.blocking ?? false,
        ...(read.value.dialog === undefined ? {} : { dialog: read.value.dialog }),
      }
    : undefined;
}

/**
 * A ferret's own pane, through Ferrets' form seam (`FerretHarness.form`): the runner reads it masked and guards every key
 * with `kernel.act(<pane>, 'keys')`, so a Vault hold presses NOTHING and answers a refusal. Nothing here names a tmux pane.
 */
/**
 * Whether a key may have been typed. ONLY a closed refusal (`refused`: a hold, a changed launch, a declined confirmation) proves nothing
 * was typed, and only that is `false` (so only that may be tried again). A rejection (a send-keys that timed out on a busy computer may
 * HAVE typed the key) and `unconfirmed` are UNSURE and answer `true`: no caller ever types a second key for them; the caller reads the
 * pane to see what happened.
 */
const mayHaveTyped = (typed: { readonly ok: boolean; readonly error?: unknown } | undefined): boolean =>
  typed === undefined ||
  typed.ok ||
  !(typeof typed.error === 'object' && typed.error !== null && 'refused' in typed.error);

/**
 * The Warden's one way to say a word to a ferret after a decline: Conversation's verified send (its ledger drops a repeat of the same
 * `sendId`, retries and queues a busy ferret's message, and answers a dead ferret with a refusal).
 */
export type SayHint = (sessionId: string, text: string, sendId: string) => Promise<unknown>;

/**
 * The send id of ONE hint: the ferret and a DIGEST of the hint's key (a rule id and a dialog id could pass 128 characters, which a send
 * refuses, and a refusal is swallowed: no hint). No key: an id of its own.
 */
export const hintSendId = (sessionId: string, key: string | undefined): string =>
  `warden-hint-${sessionId.slice(0, 64)}-${key === undefined ? crypto.randomUUID() : createHash('sha256').update(key).digest('hex').slice(0, 32)}`;

export function ferretClearPane(
  ferrets: Pick<FerretsApi, 'harness' | 'prompt'> & Partial<Pick<FerretsApi, 'handle'>>,
  mayNudge?: (sessionId: string) => Promise<boolean>,
  say?: SayHint,
): Pick<DialogClearPorts, 'frame' | 'key' | 'nudge' | 'words'> {
  const form = async (sessionId: string) => (await ferrets.harness?.(sessionId as FerretId))?.form;
  const launch = async (id: string) => await ferrets.handle?.(id as FerretId).catch(() => undefined);
  return {
    // A failed read is UNREADABLE, never "no dialog": only a successful read of a screen that shows none may end a receipt.
    words: async sessionId => {
      const prompt = await ferrets.prompt?.(sessionId as FerretId).catch(() => undefined);
      return prompt?.unreadable === true || (prompt === undefined && ferrets.prompt !== undefined)
        ? UNREADABLE
        : dialogWordsOf(prompt);
    },
    frame: async (sessionId): Promise<ClearFrame | undefined> => {
      const before = await launch(sessionId);
      if (ferrets.handle !== undefined && before === undefined) return undefined;
      const frame = await readFrame(await form(sessionId));
      if (frame === undefined || (await launch(sessionId)) !== before) return undefined;
      return before === undefined ? frame : { ...frame, launch: before };
    },
    // The write path: ONE fresh read of the pane, the caller's test on it, then the key. A frame that is unreadable or no
    // longer the screen the key was planned for presses nothing (a composer swapped in after the look must not get an Esc).
    key: async (sessionId, key, stillOn, only) => {
      const seam = await form(sessionId);
      if (only !== undefined && seam?.keyOnly !== undefined) {
        const typed = await seam
          .keyOnly(key, {
            launch: only.launch,
            ...(only.last === undefined ? {} : { last: only.last }),
            // The final capture first, then the caller's hold and record checks (and any spend), then the key.
            confirm: async () => {
              const live = await readFrame(seam);
              return live !== undefined && stillOn(live) && (await only.confirm());
            },
          })
          .catch(() => undefined);
        return mayHaveTyped(typed);
      }
      if (only?.required === true) return false;
      if (only !== undefined && !(await only.confirm())) return false;
      const live = await readFrame(seam);
      if (live === undefined || !stillOn(live)) return false;
      if (seam === undefined) return false;
      const typed = await seam.key(key).catch(() => undefined);
      return mayHaveTyped(typed);
    },
    // Connectivity is checked after acquiring the harness, and again before a queued fallback.
    // ONE call, never a second: whether it was typed, queued, retried or refused is the verified send's own record. A hint with no
    // key still gets one id of its own, so even a caller that forgot the key says it at most once per call.
    nudge: (sessionId, text, key) => {
      if (say === undefined) return;
      void (async () => {
        if (mayNudge !== undefined && !(await mayNudge(sessionId))) return;
        await say(sessionId, text, hintSendId(sessionId, key));
      })().catch(() => undefined);
    },
  };
}
