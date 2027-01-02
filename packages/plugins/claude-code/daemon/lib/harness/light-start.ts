import {
  ARTIFACT_SWITCH,
  ARTIFACT_TOOL,
  LIGHT_START_SKILLS,
  LIGHT_START_TOOLS,
} from '../../../contract/light-start.ts';

/**
 * THE LIGHT START, LAID BENEATH A FERRET'S OWN SETTINGS (`contract/light-start.ts` says what it leaves out and why).
 *
 * It is added here and not as a settings file of its own, for three reasons: a list such as `permissions.deny` is REPLACED by the next
 * file, so the person's own list would throw ours away, or ours theirs; a tool one file denies no other file can allow again; and the
 * built-in settings of a runtime reach only the command a person starts by hand, never a ferret's home.
 *
 * SWITCHING BACK ON is said in Claude's own words, by a settings item of the profile or by the project's approved settings:
 * `permissions.allow: [Workflow]` for a tool, `enableArtifact: true` for Artifact, `skillOverrides: {loop: on}` for a skill.
 */
type Document = Readonly<Record<string, unknown>>;

const fields = (value: unknown): Document =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Document) : {};
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** The tools a document asks for by name: allowed, or to be asked about, whole (`Workflow`) or for some calls (`Workflow(review)`). */
const wanted = (document: Document): readonly string[] => [
  ...['allow', 'ask'].flatMap(key =>
    list(fields(document.permissions)[key]).flatMap(rule =>
      typeof rule === 'string' ? [rule.replace(/\(.*$/su, '').trim()] : [],
    ),
  ),
  ...(document[ARTIFACT_SWITCH] === true ? [ARTIFACT_TOOL] : []),
];

/**
 * `own` with the light start beneath it. `project` are the project's approved documents: they are merged by Claude itself from another
 * file, where a skill's own word wins, but where a denied tool stays denied; so what they ask for is left out here.
 */
export function withLightStart(own: Document, project: readonly unknown[] = []): Record<string, unknown> {
  const back = new Set([own, ...project.map(fields)].flatMap(wanted));
  const permissions = fields(own.permissions);
  const denied = list(permissions.deny);
  const { [ARTIFACT_SWITCH]: artifact, ...rest } = own;
  // Somebody who switched Artifact off keeps it off; asked for, the switch is left out, for `false` in any file is the last word.
  const off = artifact === false || !back.has(ARTIFACT_TOOL);
  return {
    ...rest,
    ...(off ? { [ARTIFACT_SWITCH]: false } : {}),
    permissions: {
      ...permissions,
      deny: [...denied, ...LIGHT_START_TOOLS.filter(tool => !back.has(tool) && !denied.includes(tool))],
    },
    skillOverrides: { ...LIGHT_START_SKILLS, ...fields(own.skillOverrides) },
  };
}
