import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { StatePort } from '@ferretry/kernel/contract';
import { LOGINS_UNTRIED } from '../../../contract/index.ts';
import type { LoginAnswers, UntriedStore } from '../../lib/credentials/untried.ts';

/** `state/logins/untried.json`: login ids only, in the kernel's private, atomic file. */
export const untriedStore = (state: Pick<StatePort, 'read' | 'update'>): UntriedStore => ({
  read: async () => {
    const read = await state.read(LOGINS_UNTRIED);
    if (!read.ok) throw new Error('the list of logins nobody has tried could not be read');
    return read.value?.logins ?? [];
  },
  update: async change => {
    const written = await state.update(LOGINS_UNTRIED, now => ({
      format: 1 as const,
      logins: [...change(now?.logins ?? [])],
    }));
    if (!written.ok) throw new Error('the list of logins nobody has tried could not be written');
  },
});

const wroteItself = (data: unknown): boolean =>
  typeof data === 'object' && data !== null && (data as { readonly synthetic?: unknown }).synthetic === true;

/** Looks into the conversations of the ferrets on a login, through Ferrets' read-only door. */
export const answersOf = (ferrets: () => Pick<FerretsApi, 'list' | 'reading'> | undefined): LoginAnswers => ({
  answeredOn: async login => {
    const live = ferrets();
    if (live?.reading === undefined) return false;
    for (const ferret of await live.list()) {
      if (ferret.login !== login) continue;
      const entries = (await (await live.reading(ferret.id))?.transcript.read()) ?? [];
      if (entries.some(entry => entry.role === 'assistant' && !wroteItself(entry.data))) return true;
    }
    return false;
  },
});
