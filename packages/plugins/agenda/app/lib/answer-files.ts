/**
 * The files that went with an answer, by name, as the machine stored them (never as the page sent them): an answered item names them.
 * `answer` is the stored answer as the machine read it back (`unknown` on the wire); anything that is not a list of names reads as no files.
 */
export const filesOfAnswer = (answer: unknown): readonly string[] => {
  if (typeof answer !== 'object' || answer === null) return [];
  const names = (answer as { fileNames?: unknown }).fileNames;
  if (!Array.isArray(names)) return [];
  return names.filter((name): name is string => typeof name === 'string' && name.trim() !== '');
};

/** "2 files with this answer: a.png, b.pdf" — or nothing, when no file went. */
export const filesLine = (answer: unknown): string | undefined => {
  const names = filesOfAnswer(answer);
  if (names.length === 0) return undefined;
  return `${names.length} file${names.length === 1 ? '' : 's'} with this answer: ${names.join(', ')}`;
};
