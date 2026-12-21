/// <reference path="./skills/text.d.ts" />
import { isRecordedHarnessKey, type LaunchPartSource } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import packTools from './skills/pack-my-tools/SKILL.md' with { type: 'text' };
import makeTool from './skills/make-a-tool/SKILL.md' with { type: 'text' };
import { TOOL_AUTHORING_SKILLS } from '../../../manifest.ts';
import { toolSkillParts } from '../../lib/launch-parts.ts';

/** The two shipped skills are portable files, handed over by the ordinary skill launch seam. */
export function toolAuthoringSource(kernel: Pick<KernelPorts, 'state' | 'roots'>): LaunchPartSource {
  const skills = [
    ['make-a-tool', makeTool],
    ['pack-my-tools', packTools],
  ] as const;
  let publishing: Promise<void> | undefined;
  return {
    parts: async spec => {
      if (!isRecordedHarnessKey(spec.harness)) return [];
      publishing ??= (async () => {
        for (const [name, text] of skills) await kernel.state.write(TOOL_AUTHORING_SKILLS, text, `${name}/SKILL.md`);
      })().catch(error => {
        publishing = undefined;
        throw error;
      });
      await publishing;
      return await toolSkillParts(
        spec.harness,
        skills.map(([name]) => name),
        async name => await kernel.roots.share({ state: TOOL_AUTHORING_SKILLS, name }),
      );
    },
  };
}
