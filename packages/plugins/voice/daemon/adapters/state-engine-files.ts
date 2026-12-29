import { dirname } from 'node:path';
import type { HostFactsPort, StatePort } from '@ferretry/kernel/contract';
import { MODELS_STATE } from '../../contract/index.ts';
import { ENGINE_DIR, type EngineFile } from '../lib/engine/catalog.ts';
import type { EnginePathsPort } from '../lib/engine/ports.ts';
import { NOT_THE_PIN_SENTENCE } from '../lib/host/protocol.ts';
import { VoiceEngineError } from '../../contract/index.ts';
import { ChildStopped } from '../lib/native/stopped.ts';
import type { FileProofs } from './file-proofs.ts';
import type { BulkPort } from './voice-host-client.ts';

/**
 * The engine's downloaded files, in `state/voice/models/<ENGINE_DIR>/<role>`. A file is written whole and atomically
 * AFTER its hash was checked, by the voice host's bulk lane as it arrives; it is hashed again, there, before every load
 * (`verify`), unless the verified memo already holds it at the identity it has now.
 */
export class StateEngineFiles implements EnginePathsPort {
  constructor(
    private readonly state: StatePort,
    private readonly host: Pick<HostFactsPort, 'diskFreeBytes'>,
    private readonly bulk: Pick<BulkPort, 'put'> & Partial<Pick<BulkPort, 'may'>>,
    private readonly proofs: FileProofs,
    /** The folder under `models/` these files live in: the speech engine's by default, the reply voice's by name. */
    private readonly dir: string = ENGINE_DIR,
  ) {}

  pathOf(file: Pick<EngineFile, 'role'>): string {
    return this.state.pathOf(MODELS_STATE, this.name(file));
  }

  /** The models folder, which is what the bulk lane is told every file is under. */
  private get root(): string {
    return dirname(this.state.pathOf(MODELS_STATE, 'probe'));
  }

  private name(file: Pick<EngineFile, 'role'>): string {
    return `${this.dir}/${file.role}`;
  }

  async size(file: Pick<EngineFile, 'role'>): Promise<number | undefined> {
    return (await this.state.version(MODELS_STATE, this.name(file)))?.size;
  }

  async verify(wanted: readonly EngineFile[]): Promise<EngineFile[]> {
    const bad: EngineFile[] = [];
    for (const file of wanted) if (!(await this.proofs.verify(this.root, this.name(file), file))) bad.push(file);
    return bad;
  }

  async mayFetch(): Promise<void> {
    await this.bulk.may?.();
  }

  async put(file: EngineFile, chunks: AsyncIterable<Uint8Array>): Promise<void> {
    try {
      const written = await this.bulk.put(
        { dir: this.root, name: this.name(file), bytes: file.bytes, sha256: file.sha256 },
        chunks,
      );
      await this.proofs.proved(this.name(file), file.sha256, written);
    } catch (error) {
      // A download that failed part way (the stream threw) is the caller's own error and passes through.
      if (error instanceof VoiceEngineError) throw error;
      await this.proofs.forget(this.name(file));
      if (error instanceof Error && error.message === NOT_THE_PIN_SENTENCE)
        throw new VoiceEngineError(
          'hash_mismatch',
          `${file.label} is not the file this version expects, so it was thrown away.`,
        );
      // The voice host ended while the file came in (it was stopped, ran out of memory or crashed): say that, not a disk fault.
      if (error instanceof ChildStopped)
        throw new VoiceEngineError(
          'write_failed',
          `${file.label} was not saved because the voice host stopped. Install again.`,
          { cause: error },
        );
      throw new VoiceEngineError('write_failed', `${file.label} could not be saved on this machine.`, { cause: error });
    }
  }

  async write(file: Pick<EngineFile, 'role'>, bytes: Uint8Array): Promise<void> {
    await this.state.write(MODELS_STATE, bytes, this.name(file));
    await this.proofs.forget(this.name(file));
  }

  async remove(file: Pick<EngineFile, 'role'>): Promise<void> {
    await this.state.remove(MODELS_STATE, this.name(file));
    await this.proofs.forget(this.name(file));
  }

  /**
   * What the disk holding the models folder has free. The nearest folder above it that exists is asked (a first
   * install has none yet). A host that cannot say, or refuses, is "cannot say": Install is not blocked on a guess.
   */
  async freeBytes(): Promise<number | undefined> {
    let folder = dirname(this.state.pathOf(MODELS_STATE, `${this.dir}/free-space-probe`));
    try {
      for (;;) {
        const free = await this.host.diskFreeBytes(folder);
        if (free !== undefined) return free;
        const parent = dirname(folder);
        if (parent === folder) return undefined;
        folder = parent;
      }
    } catch {
      return undefined;
    }
  }
}
