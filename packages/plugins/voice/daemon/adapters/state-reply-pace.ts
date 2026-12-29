import type { StatePort } from '@ferretry/kernel/contract';
import { REPLY_PACE_STATE } from '../../contract/index.ts';
import { type PaceDocument, type PaceStorePort, parsePace } from '../lib/reply/pace.ts';

/** How fast this computer speaks, in `state/voice/reply-pace.json`: numbers and an engine's name, never a word that was said. */
export class StateReplyPace implements PaceStorePort {
  constructor(private readonly state: StatePort) {}

  async read(): Promise<PaceDocument | undefined> {
    const read = await this.state.read(REPLY_PACE_STATE);
    return read.ok ? parsePace(read.value) : undefined;
  }

  async write(document: PaceDocument): Promise<void> {
    await this.state.write(REPLY_PACE_STATE, { ...document });
  }
}
