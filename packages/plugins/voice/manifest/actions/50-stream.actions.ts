/** Voice mode: the voice stream, the entry a phone's own voice mode asks, and the kept words of a turn the person has not heard sent. */
import { cap } from '@ferretry/core-gate/contract';
import { route, socket } from '@ferretry/kernel/manifest';
import { fragment } from '../kit.ts';

export default fragment({
  routes: [
    // A phone's own voice mode asks the machine to tell the ferret once; the machine's stream does the same from its own side.
    route('POST /v1/voice/entry', {
      minimum: 'operator',
      caller: 'person',
      // Voice chat needs BOTH use grants, as the stream does: this is the voice half, and the handler asks for `fleet.use`.
      capability: cap('voice', 'use'),
      noStore: true,
      audit: {
        skip: "a fixed sentence of the machine's own, with none of the person's words; a stream sends it unrecorded as well",
      },
      guard: { none: 'a ferret name and a session name in; a boolean out; no pane, page or vault text' },
      naturallyIdempotent:
        "the registry's claim answers sent:false for a chat already announced, and the send carries entrySendId(session), which the Mailbox ledger dedups",
    }),
    route('POST /v1/voice/kept/:turn/send', {
      minimum: 'operator',
      caller: 'person',
      capability: cap('voice', 'use'),
      noStore: true,
      // The handler records the send itself, the way the stream records a turn it sends (a ferret id, never the words).
      audit: {
        skip: 'the handler writes the same agent.prompted record a typed send leaves: the ferret, never the words',
      },
      guard: {
        none: 'a turn number, a stream id and a ferret name in; a state out; the kept words are never returned',
      },
      naturallyIdempotent:
        "sends under the turn's original id <streamId>:<turn>, so the Mailbox ledger makes a repeat one message; a state already sent answers sent again",
    }),
    route('POST /v1/voice/kept/:turn/drop', {
      minimum: 'operator',
      caller: 'person',
      capability: cap('voice', 'use'),
      noStore: true,
      audit: { skip: 'forgets words held in memory for ten minutes; nothing is sent and nothing is read out' },
      guard: { none: 'a turn number, a stream id and a ferret name in; a state out; no words' },
      naturallyIdempotent: 'nothing kept is also dropped: a repeat answers dropped and changes nothing',
    }),
  ],
  sockets: [
    // The voice stream (§14, unit 4): the microphone up, the words down, and the machine sends each finished turn to the
    // ferret itself, which needs fleet.use as well as voice.use (checked at the start and before every send). A person's own device only: a ferret's session credential is not a grant caller, so `caller: 'person'`
    // is what keeps it from streaming audio to this machine or sending as the person.
    socket('GET /v1/voice/stream', {
      minimum: 'operator',
      caller: 'person',
      capability: cap('voice', 'use'),
      audit: {
        skip: 'a stream is opened, not an act: each message it sends is recorded by the stream itself, as a typed send is (agent.prompted, action send)',
      },
      guard: {
        none: "audio in and fixed-shape snapshots out; the words are the speaker's own, from no pane, page or vault",
      },
    }),
  ],
});
