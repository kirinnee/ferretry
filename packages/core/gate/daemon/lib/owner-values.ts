import { STEP_UP_ACTS, type OwnerValueAct } from '../../contract/index.ts';
import { ApiError } from '@ferretry/kernel/contract';
import type { OwnerValues, OwnerValueSubject, OwnerValueTarget } from '../../contract/owner-values.ts';

interface Stage {
  readonly device: string;
  readonly target: string;
  readonly act: OwnerValueAct;
  readonly expires: number;
}

/** The machine and device share one sliding-hour ledger. A refused slot adds nothing. */
export function reserveReveal(
  entries: readonly { readonly device: string; readonly at: number }[],
  device: string,
  now: number,
) {
  const live = entries.filter(each => each.at > now - 3_600_000);
  const allowed = live.length < 10 && live.filter(each => each.device === device).length < 10;
  return { allowed, reveals: allowed ? [...live, { device, at: now }] : live };
}

/** Names only, five-minute stages, and a sliding machine/device reveal budget. No plaintext is retained. */
export class OwnerValueStages implements OwnerValues {
  private readonly stages = new Map<OwnerValueSubject, Stage>();
  private readonly revoked = new Set<string>();
  constructor(
    private readonly deps: {
      readonly now: () => number;
      readonly newSubject: (target: OwnerValueTarget) => OwnerValueSubject;
      readonly record: OwnerValues['record'];
      readonly takeReveal: (device: string, now: number) => Promise<boolean>;
    },
  ) {}

  stage(device: string, target: OwnerValueTarget): OwnerValueSubject {
    if (this.revoked.has(device)) throw new ApiError(403, 'This device was revoked.', 'owner_device_revoked');
    const now = this.deps.now();
    for (const [id, stage] of this.stages) if (stage.expires <= now) this.stages.delete(id);
    const key = JSON.stringify(target);
    for (const [id, stage] of this.stages) if (stage.device === device && stage.target === key) return id;
    if (this.stages.size >= 256)
      throw new ApiError(429, 'Too many reveals are waiting. Try again shortly.', 'reveal_stages_full');
    const id = this.deps.newSubject(target);
    const act = target.kind === 'export' ? STEP_UP_ACTS.exportAccounts : STEP_UP_ACTS.revealValue;
    this.stages.set(id, { device, target: key, act, expires: now + 300_000 });
    return id;
  }

  subjectOf(
    subject: string,
    device: string,
    act: OwnerValueAct = STEP_UP_ACTS.revealValue,
  ): OwnerValueSubject | undefined {
    const id = subject as OwnerValueSubject;
    const stage = this.stages.get(id);
    return stage?.device === device && stage.act === act && stage.expires > this.deps.now() ? id : undefined;
  }

  async consume(subject: OwnerValueSubject, device: string): Promise<void> {
    const stage = this.stages.get(subject);
    if (stage === undefined || this.subjectOf(subject, device, stage.act) === undefined)
      throw new ApiError(409, 'That reveal expired or was already used. Start it again.', 'reveal_stage_gone');
    this.stages.delete(subject);
    const now = this.deps.now();
    // An export hands over every selected account at once, so it spends a slot of the SAME ledger a reveal does,
    // before anything is opened, and a full or unreadable ledger refuses it exactly as it refuses a reveal.
    if (!(await this.deps.takeReveal(device, now)))
      throw new ApiError(
        429,
        stage.act === STEP_UP_ACTS.exportAccounts
          ? 'Ten reveals and exports have already been made this hour. Try again after an hour.'
          : 'Ten reveal attempts have already been made this hour. Try again after an hour.',
        'reveal_rate_limited',
      );
  }

  revoke(device: string): void {
    this.revoked.add(device);
    for (const [id, stage] of this.stages) if (stage.device === device) this.stages.delete(id);
  }

  live(device: string): boolean {
    return !this.revoked.has(device);
  }

  async record(device: string, target: OwnerValueTarget, outcome: 'succeeded' | 'refused'): Promise<void> {
    if (outcome === 'succeeded' && this.revoked.has(device))
      throw new ApiError(403, 'This device was revoked.', 'owner_device_revoked');
    await this.deps.record(device, target, outcome);
  }
}
