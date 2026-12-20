import { definePlugin, route } from '@ferretry/kernel/manifest';
import type { ConfigDef } from '@ferretry/kernel/contract';
import {
  ArchiveKeeps,
  FERRET_WAKE_KEY,
  FerretChanged,
  FerretPurged,
  FerretWake,
  FerretsPort,
} from '@ferretry/core-ferrets/contract';
import { AttemptsFile } from './contract/attempts.state.ts';
import { MailboxConfigFile } from './contract/config.ts';
import { DeliveryWays, MailboxHosts, MailboxPort, QueueChanged } from './contract/index.ts';
import {
  cap,
  COMPOSER_ACTED_AUDIT,
  MESSAGE_SENT_AUDIT,
  QUEUE_CANCELLED_AUDIT,
  QUEUE_EDITED_AUDIT,
  SEND_CANCELLED_AUDIT,
  SEND_ENTERED_AUDIT,
  SEND_RETRIED_AUDIT,
  TURN_INTERRUPTED_AUDIT,
} from './contract/policy.ts';

// Shared descriptor pieces, as Conversation's were: the fields answer independent questions (§7.1).
const FERRET = { minimum: 'operator', caller: 'any', noStore: true } as const;
const PERSON = { minimum: 'operator', caller: 'person', noStore: true } as const;
/** The body can show a ferret's words, a transcript, a pane or a draft: built inside one `Redaction.read` (§7.3). */
const SECRETS = { guard: 'secrets' } as const;
const READ = { audit: { skip: 'read' } } as const;
/**
 * Reading a ferret's words (its send ledger, queue, handoffs) is `fleet.use` (c58-sec1), and so is every write on the same
 * path: a send, an interrupt, a retry, an Enter and a cancel on the ledger, an edit or a cancel in the queue (c58-sec3).
 * A device that may not send may not reach the send path by another route.
 */
const FLEET_USE = { capability: cap('fleet', 'use') } as const;
const ACK = { guard: { none: 'answers an acknowledgement; no pane, page or vault text' } } as const;

/**
 * Mailbox (§2.3): the one way a message reaches a ferret. Core, because every message goes through it. It decides WHEN
 * and HOW a message is delivered (the queue, its lanes and gates, the send ledger and its proof); Conversation keeps the
 * chat. It serves the queue and the send path (the twelve send, queue, ledger and composer routes) and offers two slots:
 * `mailbox.host`, which Conversation fills with what it keeps (the queue and send files, the transcript evidence, the gate),
 * and `mailbox.delivery-way`, which ways of reaching a ferret fill. It has no screen of its own.
 */
export default definePlugin({
  id: 'mailbox',
  title: 'Mailbox',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  words: [
    { word: 'mailbox', means: 'where a message to a ferret waits until it can be delivered', insteadOf: ['outbox'] },
  ],
  needs: { ferrets: FerretsPort },
  provides: { mailbox: MailboxPort },
  data: { publishes: [QueueChanged], config: [MailboxConfigFile as ConfigDef] },
  state: [AttemptsFile],
  // The Mailbox offers the delivery-way slot and contributes the first way itself (the ferret's terminal, through Ferrets).
  hooks: {
    offers: [{ hook: MailboxHosts }, { hook: DeliveryWays }],
    takes: [
      { hook: ArchiveKeeps },
      { hook: FerretChanged },
      { hook: FerretPurged },
      { hook: DeliveryWays },
      { hook: FerretWake, key: FERRET_WAKE_KEY },
    ],
  },
  actions: {
    routes: [
      // ── send, queue, ledger (session-send) ────────────────────────────────────────────────────
      route('POST /v1/ferrets/:ferretId/send', {
        naturallyIdempotent:
          'the handler requires x-fy-request-id and the send ledger is keyed on the send id: a repeat answers the first send',
        ...FERRET,
        ...FLEET_USE,
        audit: { record: MESSAGE_SENT_AUDIT },
        // The one carve-out (today's): a composer_occupied refusal returns the composer's text from the pane (the person's
        // own draft, or a peer's message a queue left stranded there).
        guard: {
          none: "answers an acknowledgement; no page or vault text, and no pane text except the composer's text a composer_occupied refusal returns, as today",
        },
      }),
      route('POST /v1/ferrets/:ferretId/interrupt', {
        ...FERRET,
        ...FLEET_USE,
        audit: { record: TURN_INTERRUPTED_AUDIT },
        ...ACK,
      }),
      // HELD ON THE DEVICE (`keep`, perf PR 5): the chat draws its last ledger and queue before the daemon answers.
      // At rest: the same redacted rows a live read returns (one `Redaction.read`; the person's own sent and queued
      // words, never a secret value), in the device's sealed per-daemon store, wiped on unpair, 4403 and a narrowed
      // standing. DISPLAY ONLY there: the outbox is the only sender. `noStore` is dropped because a held route cannot be.
      route('GET /v1/ferrets/:ferretId/sends', {
        ...FERRET,
        noStore: false,
        keep: true,
        ...FLEET_USE,
        ...READ,
        ...SECRETS,
      }),
      route('GET /v1/ferrets/:ferretId/queue', {
        ...FERRET,
        noStore: false,
        keep: true,
        ...FLEET_USE,
        ...READ,
        ...SECRETS,
      }),
      route('PATCH /v1/ferrets/:ferretId/queue/:messageId', {
        naturallyIdempotent: 'an edit sets the same words; once the message has gone to the pane it is refused',
        ...FERRET,
        ...FLEET_USE,
        audit: { record: QUEUE_EDITED_AUDIT },
        ...SECRETS,
      }),
      route('DELETE /v1/ferrets/:ferretId/queue/:messageId', {
        naturallyIdempotent: 'taking back a message that is already gone is refused and changes nothing',
        ...FERRET,
        ...FLEET_USE,
        audit: { record: QUEUE_CANCELLED_AUDIT },
        ...SECRETS,
      }),
      route('GET /v1/ferrets/:ferretId/sends/:sendId', { ...FERRET, ...FLEET_USE, ...READ, ...SECRETS }),
      route('GET /v1/ferrets/:ferretId/handoffs/:name', { ...FERRET, ...FLEET_USE, ...READ, ...SECRETS }),
      // A person's alone: a retry is the one act that clears an update-unconfirmed send's mark and types it again.
      route('POST /v1/ferrets/:ferretId/sends/:sendId/retry', {
        ...PERSON,
        ...FLEET_USE,
        audit: { record: SEND_RETRIED_AUDIT },
        ...ACK,
      }),
      route('POST /v1/ferrets/:ferretId/sends/:sendId/cancel', {
        naturallyIdempotent:
          "it acts only while the composer holds exactly that send's text, so a repeat finds nothing to clear",
        ...FERRET,
        ...FLEET_USE,
        audit: { record: SEND_CANCELLED_AUDIT },
        ...ACK,
      }),
      route('POST /v1/ferrets/:ferretId/sends/:sendId/enter', {
        naturallyIdempotent:
          "it acts only while the composer holds exactly that send's text, so a repeat finds nothing to submit",
        ...FERRET,
        ...FLEET_USE,
        audit: { record: SEND_ENTERED_AUDIT },
        ...ACK,
      }),
      route('POST /v1/ferrets/:ferretId/composer', {
        naturallyIdempotent:
          'it acts only while the composer still holds exactly the draft named, so a repeat finds nothing to act on',
        ...PERSON,
        capability: cap('terminal', 'use'),
        audit: { record: COMPOSER_ACTED_AUDIT },
        // The composer's draft text goes to a pane; the answer is the outcome word only. A refusal can quote the pane's
        // blocking prompt (masked), as today's refusal did; the draft itself is never in an answer.
        guard: {
          none: "answers an outcome word; a refusal may quote the pane's masked blocking prompt; no page or vault text",
        },
      }),
    ],
  },
  // Every ferret, Claude and Codex alike (no harness named): the pointer line a long message is delivered by is the person's
  // own message, so the ferret must act on the file without narrating it (`instructions/turn-file.md`).
  instructions: [{ id: 'turn-file', text: 'instructions/turn-file.md', when: { role: 'any' } }],
  doctor: ['mailbox-host', 'mailbox-ways'],
});
