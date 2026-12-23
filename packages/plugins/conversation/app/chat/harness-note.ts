import { classifySystemText, type SystemBlockInfo } from './system-blocks.ts';

/** The one-line notes Ferretry's ACP runner writes itself (`acp/tail/lib/entry.ts`): each IS its own label, there is no body to hide. */
const RUNNER_LINE = /^(?:Asked to allow: |Chose “[^”\n]*” for: |Context compacted \()[^\n]{1,300}$/u;

/** Harness metadata is one disclosure; its raw body is never promoted to a message or a summary. */
export function harnessNote(text: string): SystemBlockInfo {
  if (RUNNER_LINE.test(text)) return { label: text, raw: text };
  const directory = /^[ \t]*Base directory for this skill:[ \t]*([^\r\n]*)$/mu.exec(text);
  const command = /<command-name>[ \t]*\/?([^<\r\n]+)<\/command-name>/u.exec(text)?.[1]?.trim();
  const path = directory?.[1]?.trim().replace(/[\\/]+$/u, '');
  const name = path?.split(/[\\/]/u).at(-1) || command;
  const skill = directory !== null || /^[ \t]*Loaded skill\b/imu.test(text);
  const event = classifySystemText(text);
  return {
    label: skill && name !== undefined ? `Loaded skill ${name.slice(0, 160)}` : (event?.label ?? 'Harness note'),
    raw: text,
    ...(event?.tone === undefined ? {} : { tone: event.tone }),
  };
}
