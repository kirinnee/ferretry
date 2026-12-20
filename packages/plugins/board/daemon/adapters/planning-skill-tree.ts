import type { RootsPort, SharedTree, StateFileDef, StatePort } from '@ferretry/kernel/contract';
import { PLANNING_SKILL_NAME, PLANNING_SKILL_TEXT } from '../lib/work/planning-skill/text.ts';

const FILE = `${PLANNING_SKILL_NAME}/SKILL.md`;

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : value instanceof Uint8Array ? new TextDecoder().decode(value) : undefined;

/**
 * The planning skill as Board's own state: `state/board/planning-skill/ferretry-planning/SKILL.md`, written from the text
 * compiled into the binary. The file is rewritten only when it differs, so a new release replaces last release's text and a
 * launch that finds it current writes nothing. A launch shares the folder, so every ferret reads the SAME file.
 */
export class PlanningSkillTree {
  constructor(
    private readonly state: Pick<StatePort, 'read' | 'write'>,
    private readonly roots: Pick<RootsPort, 'share'>,
    private readonly file: StateFileDef,
    private readonly text: string = PLANNING_SKILL_TEXT,
  ) {}

  /** Writes the text when the stored copy is missing or different. */
  async publish(): Promise<void> {
    const read = await this.state.read(this.file, FILE);
    if (read.ok && textOf(read.value) === this.text) return;
    await this.state.write(this.file, this.text, FILE);
  }

  /** The folder to hand a launch, after `publish`. */
  async tree(): Promise<SharedTree> {
    await this.publish();
    return await this.roots.share({ state: this.file, name: PLANNING_SKILL_NAME });
  }
}
