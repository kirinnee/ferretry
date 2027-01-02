import type { StatePort } from '@ferretry/kernel/contract';
import { MAP_STATE, type MapFile, NO_MAP_FILE } from '../../contract/index.ts';
import type { MapStore } from '../lib/book.ts';

/** `state/map/ferrets/<ferret>.json`, one a ferret, made at its first word. */
export class MapFiles implements MapStore {
  constructor(private readonly state: Pick<StatePort, 'read' | 'update' | 'remove'>) {}

  async read(ferret: string): Promise<MapFile> {
    const read = await this.state.read(MAP_STATE, ferret);
    if (!read.ok) throw new Error('the file with its steps and notes is damaged');
    return read.value ?? NO_MAP_FILE;
  }

  async update(ferret: string, change: (file: MapFile) => MapFile): Promise<void> {
    const written = await this.state.update(MAP_STATE, current => change(current ?? NO_MAP_FILE), ferret);
    if (!written.ok) throw new Error('the file with its steps and notes is damaged, so nothing is written over it');
  }

  async remove(ferret: string): Promise<void> {
    await this.state.remove(MAP_STATE, ferret);
  }
}
