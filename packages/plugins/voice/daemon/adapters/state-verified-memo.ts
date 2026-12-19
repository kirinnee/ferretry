import type { StatePort } from '@ferretry/kernel/contract';
import { VERIFIED_STATE } from '../../contract/index.ts';
import { type MemoDocument, type MemoRow, parseMemo } from '../lib/native/memo.ts';
import type { MemoStorePort } from './file-proofs.ts';

/** The memo in `state/voice/verified.json` (0600, written whole and atomically by the state port). */
export class StateVerifiedMemo implements MemoStorePort {
  constructor(private readonly state: StatePort) {}

  async read(): Promise<readonly MemoRow[]> {
    const read = await this.state.read(VERIFIED_STATE);
    return read.ok ? parseMemo(read.value) : [];
  }

  async write(document: MemoDocument): Promise<void> {
    await this.state.write(VERIFIED_STATE, { rows: [...document.rows] });
  }
}
