/** One SKILL.md, read when opened and shown as the document it is: the front matter as its lines, the body as Durian Markdown. */
import { type ReadCall, useRead, WorkProse } from '@ferretry/app';
import { ContextFailure, Loading, loadFailureReason } from '@ferretry/app/ui';
import type { SkillEntry, SkillFile } from '../../contract/index.ts';
import { splitFrontMatter } from '../lib/skills-model.ts';
import { SkillSheet } from './skill-sheet.tsx';

/** Reads one SKILL.md for Open. */
export type SkillFileLoader = (path: string, call: ReadCall) => Promise<SkillFile>;

/** The front matter as the lines it is, then the body as the document it is. */
function SkillDocument({ path, content }: { readonly path: string; readonly content: string }) {
  const { frontMatter, body } = splitFrontMatter(content);
  return (
    <div className="flex min-w-0 flex-col gap-sm overflow-auto">
      {frontMatter === null || frontMatter.trim() === '' ? null : (
        <pre
          className="m-0 whitespace-pre-wrap break-words rounded-control bg-surface-2 p-xs font-mono text-2xs text-muted"
          data-context-skill-front-matter=""
        >
          {frontMatter}
        </pre>
      )}
      <WorkProse fileKey={`skill:${path}`} text={body} />
    </div>
  );
}

export function SkillFileSheet({
  skill,
  load,
  machineName,
  onClose,
}: {
  readonly skill: Pick<SkillEntry, 'name' | 'path'>;
  readonly load: SkillFileLoader;
  readonly machineName: string;
  readonly onClose: () => void;
}) {
  const file = useRead(call => load(skill.path, call), [load, skill.path]);
  return (
    <SkillSheet name="file" title={skill.name} closeLabel="Close SKILL.md" onClose={onClose}>
      <div className="flex min-w-0 flex-col gap-sm" data-context-skill-file={skill.name}>
        <p className="m-0 break-all font-mono text-2xs text-faint">{skill.path}</p>
        {file.error !== undefined ? (
          <ContextFailure
            machineName={machineName}
            what={`open ${skill.name}’s SKILL.md`}
            reason={loadFailureReason(file.error)}
            onRetry={() => void file.reload()}
          />
        ) : file.value !== undefined ? (
          <SkillDocument content={file.value.content} path={skill.path} />
        ) : (
          <Loading kind="page" label="Reading SKILL.md…" />
        )}
      </div>
    </SkillSheet>
  );
}
