/**
 * What an AGENT's write of `config/skills/<name>.yaml` is held for (the kernel's `heldForAgents`): EVERY change, taking a skill
 * out too. A skill is more than text: its `SKILL.md` can carry hooks, tools that run without asking and lines that run a command. The
 * file holds only the NAMES of installed skills, so the card shows those and says that the skill's own files are not there.
 * The owner's own ways in (the app, `fy`, an import, an install) are not held.
 */
import type { HeldWords } from '@ferretry/kernel/contract';
import { heldUnlessHarmless } from '@ferretry/std';
import type { SkillsItem } from './wire.ts';

export const skillsItemAgentHeld = (
  before: SkillsItem | undefined,
  after: SkillsItem | undefined,
): readonly HeldWords[] =>
  heldUnlessHarmless('list of skills', before, after).map(({ words, plain }) => ({
    words: `${words}. A skill can run commands; its own files are not shown here`,
    plain,
  }));
