import type { LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';

/** What a ferret is told about words: one line, and none when this plugin is off. */
export const ulInstruction = (binary: string): string =>
  `Words the owner may not know: explain each once, where you raise the item: \`${binary} agenda add … --term "WORD=meaning"\`; on an item that stands: \`${binary} ul set A12 "WORD|other name=meaning"\`. Every use in its text then shows the meaning, so do not explain it in the sentence too.`;

export const ulParts = (binary: string): LaunchPartSource => ({
  parts: async (): Promise<readonly LaunchPart[]> => [{ kind: 'instruction', id: 'ul', text: ulInstruction(binary) }],
});
