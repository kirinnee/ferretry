/**
 * THE CONTEXT VIEW (`ferret.side:context`): where a ferret's, or a whole pack's, tokens went, turn by turn. It opens as an
 * instance tab from "+" or the ferret menu and is never a fixed tab. One scrollable page of sections under hairlines
 * (no boxes): a strip of figures, the context growth chart, where the billed input went, the turns and the tools.
 *
 * A section is drawn only when it has something to say. Where the transcripts hold no figure the page says why in a
 * sentence; it never shows a blank or a zero for a number it does not have.
 */
import { useEffect, useState } from 'react';
import type { ContextAnalysis, ContextMember, ContextScope } from '../../../contract/index.ts';
import { DataViewSwitch, Fold, FoldControls, FoldPage, Loading } from '@ferretry/app/ui';
import type { UsageClient } from '../../shell.ts';
import { useInsightsTimeZone } from '../../lib/insights-time-zone.ts';
import { clockText } from '../time/format.ts';
import { agoText } from './format.ts';
import {
  commandsSummary,
  compareSummary,
  fixedSummary,
  growthSummary,
  inputSummary,
  insightsSummary,
  repeatsSummary,
  subFerretsSummary,
  toolsSummary,
  turnsSummary,
} from './context-summaries.ts';
import { CompareTable } from './compare-table.tsx';
import { CommandsView } from '../commands/commands-view.tsx';
import { FixedLoadTable } from './fixed-load-table.tsx';
import { GrowthChart } from './growth-chart.tsx';
import { InsightList } from './insight-list.tsx';
import { KpiStrip } from './kpi-strip.tsx';
import { RepeatsTable } from './repeats-table.tsx';
import { ScopeSwitch } from './scope-switch.tsx';
import { SubFerretsTable } from './sub-ferrets-table.tsx';
import { ToolsTable } from './tools-table.tsx';
import { TurnsTable } from './turns-table.tsx';
import { useContextAnalysis, useContextPanelVisible } from './use-context.ts';
import { WhereInputWent } from './where-input-went.tsx';

/** One folding section of the page: closed at first with its one line; the hint is said once it is open. */
function Section({
  id,
  title,
  hint,
  summary,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly hint?: string;
  readonly summary: string;
  readonly children: React.ReactNode;
}) {
  return (
    <Fold className="mt-2 border-t border-border" id={id} summary={summary} title={title}>
      {hint === undefined ? null : <p className="ctx-mut ctx-cap">{hint}</p>}
      {children}
    </Fold>
  );
}

/** What the page says above its figures: the scope's size, what is estimated and when it was computed. */
function Header({
  analysis,
  now,
  busy,
  upToDate,
  onReload,
}: {
  readonly analysis: ContextAnalysis;
  readonly now: number;
  readonly busy: boolean;
  /** When this page last heard the daemon say "nothing changed" (its own clock); the answer's `computedAt` is old by then. */
  readonly upToDate?: number | undefined;
  readonly onReload: () => void;
}) {
  const { kpis } = analysis;
  return (
    <div className="ctx-vt">
      <span>
        {kpis.turns} turns · {kpis.calls} calls · {kpis.ferrets} {kpis.ferrets === 1 ? 'ferret' : 'ferrets'}
      </span>
      <span className="ctx-mut ctx-hint">
        ~ = estimated · the rest measured ·{' '}
        {busy
          ? 'reading…'
          : upToDate === undefined
            ? `computed ${agoText(now - Date.parse(analysis.computedAt))}`
            : `up to date ${agoText(now - upToDate)}`}
      </span>
      <span className="ctx-view">
        <DataViewSwitch />
        <button type="button" className="ctx-btn" onClick={onReload} disabled={busy}>
          Recompute
        </button>
      </span>
    </div>
  );
}

/** The sentences that say what was not read, and why. */
function Notes({ analysis }: { readonly analysis: ContextAnalysis }) {
  const unread = analysis.members.filter(member => member.note !== undefined);
  if (analysis.partial === null && unread.length === 0) return null;
  return (
    <div className="ctx-notes" data-context-notes="">
      {analysis.partial === null ? null : (
        <p className="ctx-warn">
          Partial: {analysis.partial.why} ({analysis.partial.readFerrets} of {analysis.partial.ofFerrets} ferrets read
          in full.)
        </p>
      )}
      {unread.map(member => (
        <p key={member.id}>
          <b>{member.name}</b> — {member.note}
        </p>
      ))}
    </div>
  );
}

export function ContextPanel({
  client,
  subject,
  initialScope = 'pack',
  now = () => Date.now(),
}: {
  readonly client: UsageClient;
  /** The ferret whose page this is: the root of the pack. */
  readonly subject: string | undefined;
  readonly initialScope?: ContextScope;
  readonly now?: () => number;
}) {
  const [chosen, setChosen] = useState<string | undefined>(initialScope === 'self' ? subject : undefined);
  const [members, setMembers] = useState<readonly ContextMember[]>([]);
  const ferret = chosen ?? subject ?? '';
  const scope: ContextScope = chosen === undefined ? 'pack' : 'self';
  const { ref, shown } = useContextPanelVisible(ferret);
  const { read, reload } = useContextAnalysis(client, ferret, scope, shown);
  const { zone } = useInsightsTimeZone();
  const analysis = read.kind === 'ready' ? read.analysis : read.kind === 'loading' ? read.previous : undefined;
  // The chips are the PACK's ferrets: kept while one of them is chosen, whose own answer names only itself.
  useEffect(() => {
    if (read.kind === 'ready' && read.analysis.scope === 'pack') setMembers(read.analysis.members);
  }, [read]);

  if (subject === undefined) return <p className="ctx-cap">Open a ferret to see where its tokens went.</p>;
  return (
    <div ref={ref} className="ctx" data-context-panel="">
      <ScopeSwitch members={members} subject={subject} selected={chosen} onChoose={setChosen} />
      {read.kind === 'refused' ? (
        <div className="ctx-refused" role="alert">
          <p>{read.why}</p>
          <button type="button" className="ctx-btn" onClick={() => reload(false)}>
            Try again
          </button>
        </div>
      ) : analysis === undefined ? (
        // A panel nobody is looking at has not begun to read, so it is not waiting: a loader there would be a wait that never ends.
        shown ? (
          <Loading kind="panel" label="Reading the context…" />
        ) : (
          <p className="ctx-cap" role="status">
            Reading the context…
          </p>
        )
      ) : (
        <>
          <Header
            analysis={analysis}
            busy={read.kind === 'loading'}
            now={now()}
            onReload={() => reload(true)}
            upToDate={read.kind === 'ready' && read.unchanged ? read.readAt : undefined}
          />
          {read.kind === 'ready' && read.since !== undefined ? (
            <p className="ctx-cap" data-context-stale="">
              Not updated since {clockText(read.since, zone, { seconds: false, day: false })}: the last read failed, so
              these figures are the ones from then.
            </p>
          ) : null}
          <Notes analysis={analysis} />
          <KpiStrip analysis={analysis} />
          {analysis.kpis.calls === 0 && analysis.growth.series.every(series => series.points.length === 0) ? (
            <p className="ctx-cap">
              No model request was found in the transcripts read, so there are no per-turn numbers yet.
            </p>
          ) : (
            <FoldPage page="usage-context">
              <FoldControls className="mt-3" />
              <Section
                hint="size after each request vs the window · compactions and cache misses marked"
                id="growth"
                summary={growthSummary(analysis)}
                title="Context growth"
              >
                <GrowthChart analysis={analysis} selected={chosen} />
              </Section>
              <Section
                hint="is this unusual?"
                id="compare"
                summary={compareSummary(analysis)}
                title="Compared with your packs"
              >
                <CompareTable analysis={analysis} />
              </Section>
              <Section
                hint="ranked by savings · suggestions only"
                id="insights"
                summary={insightsSummary(analysis)}
                title="Insights"
              >
                <InsightList analysis={analysis} client={client} />
              </Section>
              <Section
                hint="billed input by source, all calls"
                id="input"
                summary={inputSummary(analysis)}
                title="Where the input went"
              >
                <WhereInputWent analysis={analysis} />
              </Section>
              <Section
                hint="what every call carries before any work"
                id="fixed"
                summary={fixedSummary(analysis)}
                title="Fixed load at start"
              >
                <FixedLoadTable analysis={analysis} />
              </Section>
              <Section hint="one row per turn, by start time" id="turns" summary={turnsSummary(analysis)} title="Turns">
                <TurnsTable analysis={analysis} />
              </Section>
              <Section
                hint="what running things cost"
                id="commands"
                summary={commandsSummary(analysis)}
                title="Commands"
              >
                <CommandsView cost={analysis.commands} />
              </Section>
              <Section
                hint="result tokens added to the context"
                id="tools"
                summary={toolsSummary(analysis)}
                title="Tools"
              >
                <ToolsTable analysis={analysis} />
              </Section>
              <Section
                hint="the same file read more than once"
                id="repeats"
                summary={repeatsSummary(analysis)}
                title="Repeats"
              >
                <RepeatsTable analysis={analysis} />
              </Section>
              <Section
                hint="brief down · result up"
                id="sub-ferrets"
                summary={subFerretsSummary(analysis)}
                title="Sub-ferrets"
              >
                <SubFerretsTable analysis={analysis} />
              </Section>
            </FoldPage>
          )}
        </>
      )}
    </div>
  );
}
