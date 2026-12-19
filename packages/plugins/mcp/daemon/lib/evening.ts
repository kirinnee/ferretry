import { type AsksApiV2, oneLine } from '@ferretry/core-asks/contract/v2';
import { Temporal } from '@js-temporal/polyfill';
import { InstantSchema } from '@ferretry/std';
import {
  eveningKey,
  type EveningSnapshot,
  type EveningState,
  type OvernightCredential,
} from '../../contract/evening.ts';

export interface EveningPorts {
  readonly nowMs: () => number;
  readonly timeZone: () => Promise<string | undefined>;
  /** MCP's OAuth connection summaries; no token reader is handed to this job. */
  readonly credentials: () => Promise<readonly OvernightCredential[]>;
  /** W4 seam: tool installs supply metadata through the same shape, never their credential. */
  readonly tools?: () => Promise<readonly OvernightCredential[]>;
  readonly read: () => Promise<EveningState>;
  readonly write: (state: EveningState) => Promise<void>;
  readonly asks: Pick<AsksApiV2, 'raise'>;
}

/** One scan per local date, including an empty scan; a pending snapshot survives a failed raise or daemon restart. */
export class EveningSignIns {
  constructor(private readonly ports: EveningPorts) {}

  async tick(): Promise<void> {
    const zone = await this.ports.timeZone();
    if (zone === undefined) return;
    const now = Temporal.Instant.fromEpochMilliseconds(this.ports.nowMs()).toZonedDateTimeISO(zone);
    if (now.hour !== 21) return;
    const day = now.toPlainDate().toString();
    let state = await this.ports.read();
    let night = state.nights.find(entry => entry.day === day);
    if (night?.sent === true) return;
    if (night === undefined) {
      // Calendar arithmetic: on a DST night this span is 11 or 13 hours, never an assumed 12 hours.
      const morning = now.toPlainDate().add({ days: 1 }).toZonedDateTime({ timeZone: zone, plainTime: '09:00' });
      const credentials = [...(await this.ports.credentials()), ...((await this.ports.tools?.()) ?? [])];
      const rows: EveningSnapshot['rows'] = [];
      for (const credential of credentials) {
        const expiry = InstantSchema.safeParse(credential.expiresAt);
        if (credential.renewable || !expiry.success || Date.parse(expiry.data) >= morning.epochMilliseconds) continue;
        rows.push({
          id: credential.id,
          name: credential.name,
          expiresAt: expiry.data,
          ends: new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(
            new Date(expiry.data),
          ),
        });
      }
      rows.sort((a, b) => a.expiresAt.localeCompare(b.expiresAt) || a.id.localeCompare(b.id));
      night = { day, timeZone: zone, rows, sent: rows.length === 0 };
      state = { format: 1, nights: [...state.nights, night].slice(-32) };
      await this.ports.write(state);
    }
    if (night.sent) return;
    const first = night.rows[0]!;
    await this.ports.asks.raise(
      {
        kind: 'task',
        raisedBy: 'daemon',
        about: { kind: 'machine' },
        title:
          `Sign in before bed: ${oneLine(first.name)} ends ${first.ends}${night.rows.length > 1 ? ` (+${String(night.rows.length - 1)})` : ''}`.slice(
            0,
            240,
          ),
        why: 'These sign-ins expire before 9 AM and cannot renew by themselves. Sign in before bed so your ferrets can keep working.',
        context: JSON.stringify(night),
        howToResolve:
          'Use Sign in beside each row. You can also open Settings › Sign-ins. Snoozing or dismissing this ask will not make another tonight.',
      },
      { requestId: eveningKey(day), raiseKey: eveningKey(day) },
    );
    const sent = { ...night, sent: true };
    await this.ports.write({ ...state, nights: state.nights.map(entry => (entry.day === day ? sent : entry)) });
  }
}
