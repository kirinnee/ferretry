import type { TranscriptEntry } from './transcript-entries.ts';
import { readUserMessage } from './user-message.ts';
import { classifySystemText } from './system-blocks.ts';

/** One user-channel record may be the owner, a handoff, a notice, or several peers. */
export function messageEntries(entry: TranscriptEntry): readonly TranscriptEntry[] {
  const message = readUserMessage(entry.text);
  const { label: _label, ...unlabelled } = entry;
  if (message.kind === 'combined')
    return message.parts.map((part, index) => ({
      ...unlabelled,
      id: index === 0 ? entry.id : `${entry.id}~${index + 1}`,
      kind: 'user',
      text: part.body,
      peer: part.from,
    }));
  if (message.kind === 'human') {
    const event = classifySystemText(message.text);
    return [
      event === null
        ? { ...entry, text: message.text }
        : {
            ...unlabelled,
            kind: 'system',
            text: event.summary ?? event.label,
            event,
          },
    ];
  }
  // Ferretry's own sentence keeps the rows it always had: what it says decides, and the line only says whose it is.
  if (message.kind === 'automatic' && message.source.kind === 'ferretry') {
    const event = classifySystemText(message.body);
    return [
      event === null
        ? { ...unlabelled, kind: 'user', text: message.body, automatic: message.source }
        : { ...unlabelled, kind: 'system', text: event.summary ?? event.label, event },
    ];
  }
  if (message.kind === 'automatic')
    return [{ ...unlabelled, kind: 'user', text: message.body, automatic: message.source }];
  if (message.kind === 'handoff') return [{ ...entry, text: message.text, handoff: message.pointer }];
  return [
    message.kind === 'notice'
      ? { ...unlabelled, kind: 'system', text: message.text, notice: true }
      : { ...unlabelled, kind: 'user', text: message.body, peer: message.from },
  ];
}
