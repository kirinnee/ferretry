/** One step of lineage: the ferret that started this one. */
export interface FerretParents {
  parentOf(ferretId: string): Promise<string | undefined>;
}
