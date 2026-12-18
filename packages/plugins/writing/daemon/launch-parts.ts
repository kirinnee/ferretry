import type { LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';
import { writingInstruction } from '../contract/index.ts';

/**
 * What Writing adds to every launch (`launch.parts`): the owner's prompt as an instruction, read at the launch, so an
 * edit is in the next ferret started. Every role reads it (a helper writes titles too).
 */
export function writingParts(prompt: () => string, binaryName: string): LaunchPartSource {
  return {
    async parts(): Promise<readonly LaunchPart[]> {
      return [{ kind: 'instruction', id: 'writing-prompt', text: writingInstruction(prompt(), binaryName) }];
    },
  };
}
