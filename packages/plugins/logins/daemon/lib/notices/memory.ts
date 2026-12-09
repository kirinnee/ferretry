import type { StatePort } from '@ferretry/kernel/contract';
import { LOGINS_NOTICES, type NoticesState } from '../../../contract/index.ts';
import type { NoticeMemoryStore } from './types.ts';

const EMPTY_NOTICES: NoticesState = { format: 1, raised: {}, tokenReminded: {}, subscriptionReminded: {} };

/**
 * The notices' memory in `state/logins/notices.json`. A file that is missing or damaged reads as empty, so the worst it
 * can do is say one notice again once the agenda has also forgotten it; a write that fails throws and the pass tries again.
 */
export class StateNoticeMemory implements NoticeMemoryStore {
  constructor(private readonly state: Pick<StatePort, 'read' | 'update'>) {}

  async read(): Promise<NoticesState> {
    const read = await this.state.read(LOGINS_NOTICES).catch(() => undefined);
    return read === undefined || !read.ok || read.value === undefined ? EMPTY_NOTICES : read.value;
  }

  async write(next: NoticesState): Promise<void> {
    const written = await this.state.update(LOGINS_NOTICES, () => next);
    if (!written.ok) throw new Error('the login notices memory could not be written');
  }
}
