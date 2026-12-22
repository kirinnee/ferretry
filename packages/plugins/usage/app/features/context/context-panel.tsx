/** Context (ferret.side): where a ferret's, or its pack's, tokens went, from the daemon's analysis of the transcripts. */
import { SelectBox } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useState } from 'react';
import type { ContextAnalysis, ContextMember, ContextScope } from '../../../contract/index.ts';
import type { UsageClient } from '../../shell.ts';
import {
  CompareTable,
  FixedLoadTable,
  RepeatsTable,
  SubFerretsTable,
  ToolsTable,
  TurnsTable,
  WhereInputWent,
} from './context-tables.tsx';
import { agoText, durationText, percentText, tokensText, usdText } from './format.ts';
import { GrowthChart } from './growth-chart.tsx';
import { InsightList } from './insight-list.tsx';
import { useContextAnalysis, useContextPanelVisible } from './use-context.ts';

function Section({
  title,
  hint,
  children,
}: {
  readonly title: string;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="ctx-sec">
      <div className="ctx-sh">
        <h2>{title}</h2>
        {hint === undefined ? null : <span>{hint}</span>}
      </div>
      {children}
    </section>
  );
}

function Kpi({ label, value, sub, title }: { label: string; value: string; sub: string; title?: string | undefined }) {
  return (
    <div className="ctx-kpi" {...(title === undefined ? {} : { title })}>
      <div className="ctx-kpi-l">{label}</div>
      <div className="ctx-kpi-v">{value}</div>
      <div className="ctx-kpi-s">{sub}</div>
    </div>
  );
}

function KpiStrip({ analysis }: { readonly analysis: ContextAnalysis }) {
  const { kpis } = analysis;
  const { cost, peak } = kpis;
  const peakName =
    peak === null ? '' : (analysis.members.find(member => member.id === peak.ferret)?.name ?? peak.ferret);
  const peakSub =
    peak === null
      ? 'no request stated one'
      : peak.window === null
        ? `${peakName} #${peak.turn} · window not stated`
        : `${peakName} #${peak.turn} · ${percentText((peak.tokens / peak.window) * 100)} of ${tokensText(peak.window)}`;
  return (
    <div className="ctx-kpis" data-context-kpis="">
      <Kpi
        label="Cost"
        value={cost.unpricedCalls === 0 || cost.usdMicros > 0 ? usdText(cost.usdMicros) : '—'}
        sub={
          cost.unpricedCalls === 0
            ? analysis.partial === null
              ? 'at list prices'
              : 'at least · at list prices'
            : `${cost.unpricedCalls} of ${kpis.calls} calls unpriced`
        }
        title={cost.why}
      />
      <Kpi label="Tokens in" value={tokensText(kpis.tokensIn)} sub={`${tokensText(kpis.tokensInNew)} not cached`} />
      <Kpi
        label="Tokens out"
        value={tokensText(kpis.tokensOut)}
        sub={kpis.tokensIn > 0 ? `${((kpis.tokensOut / kpis.tokensIn) * 100).toFixed(1)}% of in` : 'no input billed'}
      />
      <Kpi
        label="Cache hit"
        value={kpis.cacheHitPercent === null ? '—' : percentText(kpis.cacheHitPercent)}
        sub={kpis.cacheHitPercent === null ? 'no input billed' : 'of billed input'}
      />
      <Kpi
        label="In per turn"
        value={kpis.inPerTurn === null ? '—' : tokensText(kpis.inPerTurn)}
        sub={kpis.inPerTurn === null ? 'no turns' : `${kpis.turns} turns`}
      />
      <Kpi label="Peak context" value={peak === null ? '—' : tokensText(peak.tokens)} sub={peakSub} />
      <Kpi
        label="Wall time"
        value={kpis.wallMs === null ? '—' : durationText(kpis.wallMs)}
        sub={`${kpis.calls} calls`}
      />
    </div>
  );
}

const CHIPS_UP_TO = 5;

/** Pack, this ferret, and each other member: as chips up to five, as one searchable picker beyond. */
function ScopeSwitch({
  members,
  subject,
  selected,
  onChoose,
}: {
  readonly members: readonly ContextMember[];
  readonly subject: string;
  readonly selected: string | undefined;
  readonly onChoose: (ferret: string | undefined) => void;
}) {
  if (members.length < 2) return null;
  const others = members.filter(member => member.id !== subject);
  const otherSelected = selected !== undefined && selected !== subject;
  const chip = (id: string | undefined, label: string, title?: string) => (
    <button key={id ?? 'pack'} type="button" aria-pressed={selected === id} title={title} onClick={() => onChoose(id)}>
      {label}
    </button>
  );
  return (
    <div className="ctx-scope" role="toolbar" aria-label="Scope" data-context-scope="">
      {chip(undefined, 'Pack')}
      {chip(subject, 'This ferret')}
      {others.length <= CHIPS_UP_TO ? (
        others.map(member => chip(member.id, member.name, member.note ?? member.name))
      ) : (
        <div className="ctx-pick" data-context-pick="" data-chosen={otherSelected ? '' : undefined}>
          <SelectBox
            label="Another ferret"
            className="ctx-pick-box"
            placeholder={`Another ferret (${others.length})`}
            value={otherSelected ? selected : ''}
            onChange={next => onChoose(next === '' ? undefined : next)}
            searchable="always"
            options={others.map(member => ({
              value: member.id,
              label: member.name,
              hint: `${member.harness} · ${member.turns} turns${member.note === undefined ? '' : ` · ${member.note}`}`,
            }))}
          />
        </div>
      )}
    </div>
  );
}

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
  readonly subject: string | undefined;
  readonly initialScope?: ContextScope;
  readonly now?: () => number;
}) {
  const [chosen, setChosen] = useState<string | undefined>(initialScope === 'self' ? subject : undefined);
  const [members, setMembers] = useState<readonly ContextMember[]>([]);
  const ferret = chosen ?? subject ?? '';
  const { ref, shown } = useContextPanelVisible(ferret);
  const { read, reload } = useContextAnalysis(client, ferret, chosen === undefined ? 'pack' : 'self', shown);
  const analysis = read.kind === 'ready' ? read.analysis : read.kind === 'loading' ? read.previous : undefined;
  // The pack's members stay in the switch while one of them is shown alone.
  useEffect(() => {
    if (read.kind === 'ready' && read.analysis.scope === 'pack') setMembers(read.analysis.members);
  }, [read]);
  if (subject === undefined) return <p className="ctx-cap">Open a ferret to see where its tokens went.</p>;
  const { kpis } = analysis ?? {};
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
      ) : analysis === undefined || kpis === undefined ? (
        <p className="ctx-cap" role="status">
          Reading the transcripts…
        </p>
      ) : (
        <>
          <div className="ctx-vt">
            <span>
              {kpis.turns} turns · {kpis.calls} calls · {kpis.ferrets} {kpis.ferrets === 1 ? 'ferret' : 'ferrets'}
            </span>
            <span className="ctx-mut ctx-hint">
              ~ = estimated · the rest measured ·{' '}
              {read.kind === 'loading' ? 'reading…' : `computed ${agoText(now() - Date.parse(analysis.computedAt))}`}
            </span>
            <button type="button" className="ctx-btn" onClick={() => reload(true)} disabled={read.kind === 'loading'}>
              Recompute
            </button>
          </div>
          <Notes analysis={analysis} />
          <KpiStrip analysis={analysis} />
          {kpis.calls === 0 && analysis.growth.series.every(series => series.points.length === 0) ? (
            <p className="ctx-cap">
              No model request was found in the transcripts read, so there are no per-turn numbers yet.
            </p>
          ) : (
            <>
              <Section
                title="Context growth"
                hint="size after each request vs the window · compactions and cache misses marked"
              >
                <GrowthChart analysis={analysis} selected={chosen} />
              </Section>
              <Section title="Compared with your packs" hint="is this unusual?">
                <CompareTable analysis={analysis} />
              </Section>
              <Section title="Insights" hint="ranked by savings · suggestions only">
                <InsightList analysis={analysis} client={client} />
              </Section>
              <Section title="Where the input went" hint="billed input by source, all calls">
                <WhereInputWent analysis={analysis} />
              </Section>
              <Section title="Fixed load at start" hint="what every call carries before any work">
                <FixedLoadTable analysis={analysis} />
              </Section>
              <Section title="Turns" hint="one row per turn, by start time">
                <TurnsTable analysis={analysis} />
              </Section>
              <Section title="Tools" hint="result tokens added to the context">
                <ToolsTable analysis={analysis} />
              </Section>
              <Section title="Repeats" hint="the same file read more than once">
                <RepeatsTable analysis={analysis} />
              </Section>
              <Section title="Sub-ferrets" hint="brief down · result up">
                <SubFerretsTable analysis={analysis} />
              </Section>
            </>
          )}
        </>
      )}
    </div>
  );
}
