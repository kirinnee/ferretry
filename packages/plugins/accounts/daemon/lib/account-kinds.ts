/**
 * THE KIND-SPECIFIC PARTS OF AN ACCOUNT, applied to a draft (W3-1). Pure but for the sealer and the id source it is
 * handed: a sealed value is sealed under a fresh name by the directory and only its NAME lands in the record.
 */
import { randomBytes } from 'node:crypto';
import {
  type AccountRecord,
  type ExtraFieldRecord,
  type NoteRecord,
  type PutAccountRequest,
  type RecoveryCodeRecord,
  MAX_RECOVERY_CODES,
} from '../../contract/routes/index.ts';

/** The sealed fields an account can hold, as the directory names a seal. */
export type SealRole = 'password' | 'totp' | 'extra' | 'code' | 'note' | 'ssh';

/** Seals `value` for `role` under a fresh name (and answers it). `previous` is the seal it replaces, if any. */
export type KindSealer = (role: SealRole, value: string, previous?: string) => Promise<string>;

/** A change the kind parts refuse: the directory turns it into its own refusal. */
export class KindPartsRefused extends Error {
  constructor(
    readonly why: 'no_such_field' | 'invalid_change',
    message: string,
  ) {
    super(message);
    this.name = 'KindPartsRefused';
  }
}

/** The kind-specific parts an account holds after a change. A part that is absent is not held. */
export type KindParts = Pick<AccountRecord, 'kind' | 'extras' | 'recoveryCodes' | 'note'>;

const folded = (label: string): string => label.normalize('NFKC').toLowerCase();

/** A fresh extra-field id no field of this account has. */
function freshFieldId(taken: ReadonlySet<string>): string {
  for (;;) {
    const id = `xf_${randomBytes(4).toString('hex')}`;
    if (!taken.has(id)) return id;
  }
}

async function appliedExtras(
  existing: readonly ExtraFieldRecord[] | undefined,
  inputs: NonNullable<PutAccountRequest['extras']>,
  seal: KindSealer,
): Promise<ExtraFieldRecord[]> {
  const labels = new Set<string>();
  const ids = new Set(inputs.flatMap(input => (input.id === undefined ? [] : [input.id])));
  const fields: ExtraFieldRecord[] = [];
  for (const input of inputs) {
    const label = folded(input.label);
    if (labels.has(label)) throw new KindPartsRefused('invalid_change', `two fields are called ${input.label}`);
    labels.add(label);
    const was = input.id === undefined ? undefined : existing?.find(field => field.id === input.id);
    if (input.id !== undefined && was === undefined)
      throw new KindPartsRefused('no_such_field', `there is no field ${input.id}`);
    if (input.value === undefined) {
      // Keeps what it holds; whether it is sealed cannot change without a new value.
      if (was === undefined || (was.seal !== undefined) !== input.sealed)
        throw new KindPartsRefused(
          'invalid_change',
          `${input.label} needs a new value to become ${input.sealed ? 'sealed' : 'plain'}`,
        );
      fields.push({ ...was, label: input.label });
      continue;
    }
    const id = input.id ?? freshFieldId(ids);
    ids.add(id);
    fields.push(
      input.sealed
        ? { id, label: input.label, seal: await seal('extra', input.value, was?.seal) }
        : { id, label: input.label, value: input.value },
    );
  }
  return fields;
}

/**
 * The kind-specific parts after `change`: a part left out is kept, `null` removes it. A new account is a login unless it
 * says otherwise. Recovery codes are replaced whole: every one fresh, none crossed off.
 */
export async function appliedKindParts(
  existing: Partial<KindParts> | undefined,
  change: PutAccountRequest,
  seal: KindSealer,
): Promise<KindParts> {
  const kind = change.kind ?? existing?.kind ?? (existing === undefined ? 'login' : undefined);
  const extras =
    change.extras === undefined
      ? existing?.extras
      : change.extras === null || change.extras.length === 0
        ? undefined
        : await appliedExtras(existing?.extras, change.extras, seal);
  let recoveryCodes: readonly RecoveryCodeRecord[] | undefined = existing?.recoveryCodes;
  if (change.addRecoveryCodes !== undefined) {
    if (change.recoveryCodes !== undefined)
      throw new KindPartsRefused('invalid_change', 'add codes or replace them all, not both');
    if (new Set(change.addRecoveryCodes).size !== change.addRecoveryCodes.length)
      throw new KindPartsRefused('invalid_change', 'a recovery code is listed twice');
    if ((recoveryCodes?.length ?? 0) + change.addRecoveryCodes.length > MAX_RECOVERY_CODES)
      throw new KindPartsRefused(
        'invalid_change',
        `an account keeps at most ${String(MAX_RECOVERY_CODES)} recovery codes`,
      );
    const added: RecoveryCodeRecord[] = [];
    for (const code of change.addRecoveryCodes) added.push({ seal: await seal('code', code) });
    recoveryCodes = [...(recoveryCodes ?? []), ...added];
  } else if (change.recoveryCodes !== undefined) {
    recoveryCodes = undefined;
    if (change.recoveryCodes !== null) {
      if (new Set(change.recoveryCodes).size !== change.recoveryCodes.length)
        throw new KindPartsRefused('invalid_change', 'a recovery code is listed twice');
      const sealed: RecoveryCodeRecord[] = [];
      for (const code of change.recoveryCodes) sealed.push({ seal: await seal('code', code) });
      recoveryCodes = sealed;
    }
  }
  let note: NoteRecord | undefined = existing?.note;
  if (change.note !== undefined)
    note =
      change.note === null
        ? undefined
        : change.note.private
          ? { seal: await seal('note', change.note.text, existing?.note?.seal) }
          : { text: change.note.text };
  return {
    ...(kind === undefined ? {} : { kind }),
    ...(extras === undefined ? {} : { extras: [...extras] }),
    ...(recoveryCodes === undefined ? {} : { recoveryCodes: [...recoveryCodes] }),
    ...(note === undefined ? {} : { note }),
  };
}

/** Whether an account holds a sealed part a merge would have to move: extra fields, recovery codes, a note or an SSH key. */
export const holdsKindParts = (account: Partial<KindParts> & Pick<Partial<AccountRecord>, 'ssh'>): boolean =>
  (account.extras?.length ?? 0) > 0 ||
  (account.recoveryCodes?.length ?? 0) > 0 ||
  account.note !== undefined ||
  account.ssh !== undefined;
