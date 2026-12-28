/**
 * The logins a machine has and whether each is marked "allowed for automatic moves": `GET /v1/logins`, read by shape (the
 * Warden depends on Logins' wire only through this one list, never on its schemas). Names only: a login's id and its label.
 * Logins is an optional use of the Warden: with it off the read answers `off` and the form shows no switches.
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import { isPluginOff } from './plugin-off.ts';

/** One login as the form lists it. */
export interface LoginMark {
  readonly id: string;
  /** The person's own label, else the email the harness recorded, else the id: what the switch is named. */
  readonly label: string;
  /** The mark is in effect now. */
  readonly on: boolean;
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined;

export const loginMarksFrom = (answer: unknown): readonly LoginMark[] => {
  const rows = (answer as { logins?: unknown } | null)?.logins;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row: unknown): LoginMark[] => {
    const fields = row as { id?: unknown; label?: unknown; email?: unknown; allowAutoMove?: unknown } | null;
    const id = text(fields?.id);
    return id === undefined
      ? []
      : [{ id, label: text(fields?.label) ?? text(fields?.email) ?? id, on: fields?.allowAutoMove === true }];
  });
};

export const readLoginMarks = async (client: Pick<PluginClient, 'call'>): Promise<readonly LoginMark[] | 'off'> => {
  try {
    return loginMarksFrom(await client.call<unknown>('GET /v1/logins'));
  } catch (cause) {
    if (isPluginOff(cause)) return 'off';
    throw cause;
  }
};
