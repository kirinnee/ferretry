/**
 * WHERE OTHER PLUGINS DRAW INSIDE A TRANSCRIPT ROW (`contract/slots.ts`): the chat says which daemon and ferret it is
 * drawing once, and each row mounts the panels contributed to a Conversation slot with its entry. Outside a chat that
 * provided them (a test, a harness) the slots draw nothing, exactly as a slot no plugin contributed to.
 */
import { PanelReplace, PanelSlot } from '@ferretry/app';
import { createContext, type ReactNode, useContext, useMemo } from 'react';
import {
  CONVERSATION_ROW_BODY_SLOT,
  type ConversationRowBodyProps,
  type ConversationRowEntry,
  type ConversationRowFyCommand,
  type ConversationRowProps,
  type ConversationRowToolCall,
  type ConversationSlot,
  ROW_TOOL_TEXT_LIMIT,
} from '../../contract/index.ts';
import { automaticOf } from './automatic-source.ts';
import { shellCommandOf } from './peer-delivery.ts';
import { fyCommandsOf } from './fy-commands.ts';
import { isSoleClientCommand } from './slot-command.ts';
import { ConversationBodyContext, type ConversationBodyControl } from './conversation-rest.tsx';
import type { ToolCall, TranscriptEntry } from './transcript-entries.ts';

export interface RowSlotPlace {
  readonly daemon: string;
  readonly ferret: string;
}

const RowSlotContext = createContext<RowSlotPlace | null>(null);

/** The daemon and ferret the chat is drawing, or `null` outside a chat that said (a test, a harness). */
export function useRowSlotPlace(): RowSlotPlace | null {
  return useContext(RowSlotContext);
}

export function RowSlotProvider({
  daemon,
  ferret,
  children,
}: {
  readonly daemon: string;
  readonly ferret: string;
  readonly children: ReactNode;
}) {
  const place = useMemo(() => ({ daemon, ferret }), [daemon, ferret]);
  return <RowSlotContext.Provider value={place}>{children}</RowSlotContext.Provider>;
}

/**
 * What a contributing plugin may see of a row: ONLY the fields `ConversationRowEntry` names, and only for a row whose
 * words came from the daemon's reading of this ferret's transcript, which is masked there (a value Vault masks is
 * masked in the text). A `ledger` row is this device's own record of a send that has not landed, or never will (a
 * refused send stays in the outbox): its text is what was typed here, before any daemon masked it, so it is never
 * offered to a slot. A live-draft row that waits for its message (`awaitsMessage`) is not offered either: its message is. A `tool` row also offers the shell calls whose whole script is one `fy` command (`rowSlotTools`): the
 * script and the text of its answer, from the same redacted reading, and nothing of any other tool or script. It offers the
 * words, and only the words, of the commands that ask for a card, from any script (`fyCommandsOf`). Nothing
 * else of the row (the send, the ledger record, the peer, the other tools' inputs) leaves this file.
 */
export function rowSlotEntry(
  entry: TranscriptEntry,
  control?: Pick<ConversationBodyControl, 'load' | 'cancel'> | null,
): ConversationRowEntry | null {
  if (entry.kind === 'ledger' || entry.awaitsMessage === true) return null;
  const tools = rowSlotTools(entry, control);
  const fyCommands = rowFyCommands(entry);
  return {
    id: entry.id,
    kind: entry.kind,
    text: entry.text,
    ...(entry.at === undefined ? {} : { at: entry.at }),
    ...(entry.label === undefined ? {} : { label: entry.label }),
    ...(entry.send === undefined ? {} : { send: { sendId: entry.send.sendId } }),
    ...(entry.peer === undefined && automaticOf(entry) === undefined ? {} : { peer: true as const }),
    ...(entry.speechId === undefined ? {} : { speechId: entry.speechId }),
    ...(tools.length === 0 ? {} : { tools }),
    ...(fyCommands.length === 0 ? {} : { fyCommands }),
  };
}

/** The commands of a `tool` row that ask for a card (`fy-commands.ts`); a row that stands for a sent message has none. */
export const rowFyCommands = (entry: TranscriptEntry): readonly ConversationRowFyCommand[] =>
  entry.kind !== 'tool' || entry.sent !== undefined
    ? []
    : (entry.tools ?? []).flatMap(call => fyCommandsOf(call, CLIENT_NAME));

/** The tools whose input IS a command line; only these are ever offered (never a Write, Edit or Read input). */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['bash', 'exec_command', 'shell', 'local_shell']);

/** The program name a ferret runs to reach the product; the name the conversation projection reads peer sends by. */
const CLIENT_NAME = 'fy';

/** The text a tool result carries, as the transcript reads it: `text`, else a string `content`. Never an image. */
const resultText = (result: NonNullable<ToolCall['result']>): string =>
  result.text ?? (typeof result.content === 'string' ? result.content : '');

/**
 * The shell calls of a `tool` row whose WHOLE script is exactly one plain command of a program named `fy` (`isSoleClientCommand`),
 * for a contributor that reads what a ferret asked of it. A send a ferret made (the row stands for a message, not a tool
 * group) offers none; a call with no use, whose input is no command, or whose script is anything else — another command,
 * or an `fy` command beside one (`fy status; cat .env`, `cat .env | fy send x -`, `fy $(cat k)`), a pipe, a list, a
 * redirect — is left out, so neither the script nor what it printed leaves Conversation; an answer is cut at
 * {@link ROW_TOOL_TEXT_LIMIT} characters.
 */
function rowSlotTools(
  entry: TranscriptEntry,
  control?: Pick<ConversationBodyControl, 'load' | 'cancel'> | null,
): readonly ConversationRowToolCall[] {
  if (entry.kind !== 'tool' || entry.sent !== undefined || entry.tools === undefined) return [];
  const offered: ConversationRowToolCall[] = [];
  for (const call of entry.tools) {
    const name = call.use.name;
    if (call.orphanResult === true || name === undefined || !SHELL_TOOLS.has(name.toLowerCase())) continue;
    const command = shellCommandOf(call);
    if (command === undefined || !isSoleClientCommand(command, CLIENT_NAME)) continue;
    const recordId = typeof call.result?.recordId === 'string' ? call.result.recordId : undefined;
    const owner = Symbol('row-consumer');
    offered.push({
      key: call.key,
      name,
      command,
      ...(call.ts === undefined ? {} : { ts: call.ts }),
      ...(call.result === undefined
        ? {}
        : {
            result: {
              text: resultText(call.result).slice(0, ROW_TOOL_TEXT_LIMIT),
              ...(call.result.isError === true ? { isError: true } : {}),
              ...(typeof call.result.omitted === 'number' ? { omitted: call.result.omitted } : {}),
            },
          }),
      ...(recordId === undefined || control === undefined || control === null
        ? {}
        : {
            loadResult: () => control.load(recordId, owner),
            cancelResult: () => control.cancel?.(recordId, owner),
          }),
    });
  }
  return offered;
}

/**
 * A person's own words, drawn by the panels of `conversation.row-body` instead of `fallback` (the chat's plain words),
 * which stays when no panel is contributed, when none can be drawn and outside a chat. `id` names the row (a hand-over
 * a row carries has none: it says so); `onItsWay` is the one case a row of this device only is offered to a slot (see
 * `ConversationRowBodyProps`).
 */
export function RowBodySlot({
  id,
  text,
  onItsWay = false,
  by,
  frame,
  fallback,
}: {
  readonly id: string;
  readonly text: string;
  readonly onItsWay?: boolean;
  /** Who wrote the text when it is not the person (`ConversationRowBodyProps`). */
  readonly by?: 'board';
  readonly frame?: (body: ReactNode) => ReactNode;
  readonly fallback: ReactNode;
}) {
  const place = useContext(RowSlotContext);
  if (place === null) return <>{fallback}</>;
  const props: Omit<ConversationRowBodyProps, 'fallback'> = {
    entry: { id, kind: 'user', text },
    ...(onItsWay ? { onItsWay: true } : {}),
    ...(by === undefined ? {} : { by }),
    ...(frame === undefined ? {} : { frame: frame as (body: unknown) => unknown }),
  };
  return (
    <PanelReplace
      daemon={place.daemon}
      fallback={fallback}
      props={{ ...props }}
      slot={CONVERSATION_ROW_BODY_SLOT}
      subject={place.ferret}
    />
  );
}

/** Every panel contributed to `slot`, for this row; none for a row that is only on this device. */
export function RowSlot({ slot, entry }: { readonly slot: ConversationSlot; readonly entry: TranscriptEntry }) {
  const place = useContext(RowSlotContext);
  const control = useContext(ConversationBodyContext);
  const load = control?.load;
  const cancel = control?.cancel;
  const offered = useMemo(
    () => rowSlotEntry(entry, load === undefined ? undefined : { load, ...(cancel === undefined ? {} : { cancel }) }),
    [entry, load, cancel],
  );
  if (place === null || offered === null) return null;
  const props: ConversationRowProps = { entry: offered };
  return <PanelSlot daemon={place.daemon} props={{ ...props }} quietWhenOff slot={slot} subject={place.ferret} />;
}
