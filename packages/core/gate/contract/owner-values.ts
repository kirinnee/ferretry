import {
  ApiError,
  arrivedOnHost,
  type CallContext,
  defineEvent,
  jsonResponse,
  type PlainApiResponse,
} from '@ferretry/kernel/contract';
import { z } from 'zod';
import { cap, STEP_UP_ACTS, STEP_UP_REQUIRED_CODE, type StepUpSubjectOf } from './policy.ts';
import { isFerretCall } from './standing.ts';

export type OwnerValueSubject = StepUpSubjectOf<typeof STEP_UP_ACTS.revealValue>;
export const OwnerValueTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('account'),
    account: z.string(),
    field: z.string(),
    fieldLabel: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal('secret'),
    name: z.string(),
    scope: z.enum(['machine', 'project', 'ferret']),
    scopeId: z.string().optional(),
  }),
]);
export type OwnerValueTarget = z.infer<typeof OwnerValueTargetSchema>;

/** No value may enter this port or its event. Gate owns the machine-wide budget and memory-only stages. */
export interface OwnerValues {
  stage(device: string, target: OwnerValueTarget): OwnerValueSubject;
  subjectOf(subject: string, device: string): OwnerValueSubject | undefined;
  consume(subject: OwnerValueSubject, device: string): Promise<void>;
  revoke(device: string): void;
  live(device: string): boolean;
  record(device: string, target: OwnerValueTarget, outcome: 'succeeded' | 'refused'): Promise<void>;
}

export const OwnerValueDisclosed = defineEvent(
  'gate.owner-value-disclosed',
  z.strictObject({
    device: z.string(),
    target: OwnerValueTargetSchema,
  }),
);

/** Run BEFORE any body read. No host, ferret, connector or ungoverned principal qualifies. */
export function ownerValueDevice(call: CallContext, capability: 'fleet' | 'secrets'): string {
  const credential = call.credential;
  if (
    isFerretCall(call) ||
    credential?.tokenClass !== 'device' ||
    call.request.principal?.kind !== 'device' ||
    call.governance?.governed !== true ||
    arrivedOnHost(call.request, call.presentation?.adminToken === true) ||
    credential.principal.holder !== call.request.principal.holder
  )
    throw new ApiError(403, 'Only a governed paired device can reveal a value.', 'owner_device_only');
  if (
    call.presentation?.deviceGrants?.[capability].configure !== true ||
    // The SAME demand the route descriptor declares: the subject-bound passkey is the handler's own claim, so the live
    // grant check asks no unnamed generic step-up before the reveal is staged.
    call.governance.decide(cap(capability, 'configure', { boundProof: true })).allowed !== true
  )
    throw new ApiError(403, `This device needs ${capability}.configure to reveal a value.`, 'owner_value_not_granted');
  return credential.principal.holder;
}

/** One fresh, subject-bound proof, claimed atomically even when this device is already unlocked. */
export async function claimOwnerValue(
  call: CallContext,
  values: OwnerValues,
  device: string,
  target: OwnerValueTarget,
  capability: 'fleet' | 'secrets',
): Promise<PlainApiResponse | undefined> {
  const subject = values.stage(device, target);
  if (call.claimFreshStepUp?.(STEP_UP_ACTS.revealValue, subject) !== true)
    return jsonResponse(
      {
        error: 'Confirm this reveal with your passkey.',
        code: STEP_UP_REQUIRED_CODE,
        demand: { capability, axis: 'configure', act: STEP_UP_ACTS.revealValue, subject },
      },
      403,
      { 'Cache-Control': 'no-store' },
    );
  await values.consume(subject, device);
  return undefined;
}
