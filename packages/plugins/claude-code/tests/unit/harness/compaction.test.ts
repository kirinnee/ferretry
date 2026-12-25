import { describe, it } from 'bun:test';
import { join } from 'node:path';
import {
  compactionExtrasOf,
  compactionKeepLines,
  compactionPageTemplate,
  compactionReabsorbTemplate,
} from '@ferretry/core-ferrets/contract';
import should from 'should';
import { fixedLayer } from '../../../daemon/lib/harness/fixed-layer.ts';
import {
  CLAUDE_CLEAR_COMMAND,
  CLAUDE_CLEAR_MATCHER,
  CLAUDE_COMPACT_MATCHER,
  CLAUDE_COMPACTION_HOOKS,
  CLAUDE_KEEP_COMMAND,
  CLAUDE_KEEP_LINES,
  CLAUDE_REABSORB_COMMAND,
  CLAUDE_REABSORB_LINES,
} from '../../../daemon/lib/harness/compaction.ts';
import { AGENDA_ADDS, AGENDA_CLEAR_COMMAND, AGENDA_REABSORB_COMMAND } from '../../support/compaction-parts.ts';

const AGENDA = compactionExtrasOf(AGENDA_ADDS);

/**
 * The compaction hooks in the fixed layer, as text: which events carry them and which verbs their lines name. What the hook
 * commands PRINT when a real `sh` runs them, with the work switch on and off, is the integration file of this name (a unit
 * test starts no program).
 */

/** Every `verb('<line>')` a manifest declares, as the words before its first argument: `agenda show <id>` is `agenda show`. */
async function declaredVerbs(): Promise<Set<string>> {
  const verbs = new Set<string>();
  // Core Asks owns the item verbs (`agenda add`, `agenda show`…) and `notify`; the plugins keep the rest.
  const roots = [
    join(import.meta.dir, '../../../../../core/asks'),
    ...['board', 'agenda', 'conversation'].map(plugin => join(import.meta.dir, '../../../..', plugin)),
  ];
  for (const root of roots) {
    // The manifest shell and every feature fragment under manifest/actions/ (a plugin may keep its verbs in either).
    const files = ['manifest.ts', ...(await Array.fromAsync(new Bun.Glob('manifest/actions/*.actions.ts').scan(root)))];
    const source = (await Promise.all(files.map(file => Bun.file(join(root, file)).text()))).join('\n');
    for (const [, line] of source.matchAll(/verb\('([^']+)'/gu))
      verbs.add(
        (line ?? '')
          .split(' ')
          .filter((_, at, all) => !all.slice(0, at + 1).some(w => /^[<[]/u.test(w)))
          .join(' '),
      );
  }
  return verbs;
}

/** The verbs a text tells the ferret to run: the longest declared verb after each `fy`. */
function namedVerbs(lines: readonly string[], declared: ReadonlySet<string>): { found: string[]; unknown: string[] } {
  const found: string[] = [];
  const unknown: string[] = [];
  for (const [, run] of lines.join('\n').matchAll(/\bfy ([a-z][a-z-]*(?: [a-z][a-z-]*)*)/gu)) {
    const words = (run ?? '').split(' ');
    const verb = words
      .map((_, at) => words.slice(0, words.length - at).join(' '))
      .find(candidate => declared.has(candidate));
    if (verb === undefined) unknown.push(run ?? '');
    else found.push(verb);
  }
  return { found: found.toSorted(), unknown };
}

describe('the compaction hooks in the fixed layer', () => {
  it('puts SessionStart (matcher compact) and PreCompact into the overlay, and into the fingerprinted settings nowhere else', () => {
    for (const mode of ['auto', 'skip'] as const) {
      const layer = fixedLayer(mode, '/work');
      should(layer.overlay.hooks.SessionStart?.slice(0, 2)).eql([
        { matcher: 'compact', hooks: [{ type: 'command', command: CLAUDE_REABSORB_COMMAND }] },
        { matcher: 'clear', hooks: [{ type: 'command', command: CLAUDE_CLEAR_COMMAND }] },
      ]);
      should(layer.overlay.hooks.PreCompact?.slice(0, 1)).eql([
        { hooks: [{ type: 'command', command: CLAUDE_KEEP_COMMAND }] },
      ]);
      // M7: the question hook is gone; the rest are the report hooks (./signal-hook.ts), which have their own test.
      // (and the one hook that does nothing, on Bash, in a launch that can be asked: not bypass).
      should(Object.keys(layer.overlay.hooks).toSorted()).eql([
        'Notification',
        'PreCompact',
        ...(mode === 'auto' ? ['PreToolUse'] : []),
        'SessionStart',
        'Stop',
        'UserPromptSubmit',
      ]);
      should('hooks' in layer.settings).equal(false);
    }
    should(CLAUDE_COMPACT_MATCHER).equal('compact');
    should(CLAUDE_CLEAR_MATCHER).equal('clear');
    // compact and clear print the page; `resume` and `startup` print nothing (a resumed conversation still holds it; a first start has none).
    should(CLAUDE_COMPACTION_HOOKS.SessionStart.map(group => group.matcher)).eql(['compact', 'clear']);
  });

  it('prints the page exactly once after a compaction and once after a /clear, and never at a first start or a resume', () => {
    // Claude runs a SessionStart group when its matcher (a regular expression over the whole source word) fits the source, or when it has none.
    const fires = (
      groups: ReadonlyArray<{ matcher?: string; hooks: ReadonlyArray<{ command: string }> }>,
      source: string,
    ) =>
      groups
        .filter(group => group.matcher === undefined || new RegExp(`^(?:${group.matcher})$`, 'u').test(source))
        .flatMap(group => group.hooks.map(entry => entry.command));
    for (const mode of ['auto', 'skip'] as const) {
      const groups = fixedLayer(mode, '/work', AGENDA).overlay.hooks.SessionStart as ReadonlyArray<{
        matcher?: string;
        hooks: ReadonlyArray<{ command: string }>;
      }>;
      const printed = (source: string) => fires(groups, source).filter(command => command.includes('fy agenda all'));
      should(printed('startup')).have.length(0);
      should(printed('resume')).have.length(0);
      should(printed('compact')).eql([AGENDA_REABSORB_COMMAND]);
      should(printed('clear')).eql([AGENDA_CLEAR_COMMAND]);
      // The conversation report still runs once for EVERY source: the new group changed nothing about it.
      for (const source of ['startup', 'resume', 'clear', 'compact'])
        should(fires(groups, source).filter(command => command.includes('conversation-seen'))).have.length(1);
    }
  });

  it('holds no quote, backslash or stray percent sign: the Claude hook prints these lines through a single-quoted printf', () => {
    // After a compaction AND after a /clear: both go through the same printf, and the clear text names the session folder (`%F`).
    const lines = (['compact', 'clear'] as const).flatMap(cause => {
      const page = compactionPageTemplate(AGENDA, cause);
      return [...compactionReabsorbTemplate(AGENDA, cause), ...(page?.before ?? []), ...(page?.after ?? [])];
    });
    for (const line of [...CLAUDE_REABSORB_LINES, ...CLAUDE_KEEP_LINES, ...lines])
      should(line.replaceAll(/%[sF]/gu, '')).not.match(/['\\%]/u);
  });

  it('names only verbs the 5.0 manifests declare, and exactly the ones it should', async () => {
    const declared = await declaredVerbs();
    for (const real of [
      'task show',
      'board status',
      'agenda all',
      'agenda ls',
      'agenda rules',
      'agenda show',
      'topic ls',
      'topic show',
      'topic agenda show',
      'logs',
      'transcript',
      'reply',
    ])
      should(declared.has(real)).equal(true);
    should(declared.has('task zap')).equal(false);
    const { found, unknown } = namedVerbs(compactionReabsorbTemplate(AGENDA), declared);
    should(unknown).eql([]);
    should(namedVerbs(CLAUDE_REABSORB_LINES, declared)).eql({ found: ['reply', 'transcript'], unknown: [] });
    should(found).eql([
      'agenda all',
      'agenda ls',
      'agenda rules',
      'agenda show',
      'reply',
      'topic agenda show',
      'topic ls',
      'topic show',
      'transcript',
    ]);
    should(namedVerbs(['run fy task zap now'], declared).unknown).eql(['task zap now']);
    should(namedVerbs(compactionKeepLines(AGENDA), declared).found).eql([]);
  });
});
