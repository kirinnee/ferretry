import type { FerretNames } from './lib/board/index.ts';

/** How a ferret is called in the words of an item: its name, or nothing when nobody knows one (the words then say whose ferret it is). */
export const spokenName = async (names: FerretNames, ferret: string): Promise<string | undefined> => {
  const name = await names.nameOf(ferret);
  return name === ferret || name === '' ? undefined : name.charAt(0).toUpperCase() + name.slice(1);
};
