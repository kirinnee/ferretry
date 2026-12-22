/** THROWAWAY TRIAL v2 (never committed): the one Pack page; the helpers are designed INTO the family graph. Fake data only.
 *  ?style=paint&palette=watercolour&mode=light|dark &state=folded|open|empty &view=graph|list   &sheet=light|dark */
import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState } from 'react';

const params = new URLSearchParams(window.location.search);
const html = document.documentElement;
html.dataset.style = params.get('style') ?? 'paint';
html.dataset.palette = params.get('palette') ?? 'watercolour';
html.dataset.mode = params.get('mode') ?? 'light';
html.dataset.theme = `${html.dataset.palette}-${html.dataset.mode}`;
document.body.style.margin = '0';

type Tone = 'needs' | 'working' | 'waiting' | 'ended';
/** The words of lib/helper-state.ts. */
const WORD: Record<Tone, string> = { needs: 'Needs you', working: 'Working', waiting: 'Waiting', ended: 'Ended' };
interface Ferret {
  readonly id: string; readonly name: string; readonly model: string; readonly tone: Tone;
  readonly said?: string; readonly turns: string; readonly tokens: string; readonly context: string; readonly cost: number;
  readonly below?: readonly Ferret[];
}
const f = (id: string, name: string, model: string, tone: Tone, cost: number, said?: string, o: Partial<Ferret> = {}): Ferret => ({
  id, name, model, tone, cost, turns: '3', tokens: '0.9M', context: '38%', ...(said === undefined ? {} : { said }), ...o,
});
const TOMI = f('tomi', 'tomi', 'Opus 5.5', 'needs', 2.63, 'Two migration orders are safe: backfill first, or dual-write first? I need your call.', { turns: '4', tokens: '1.9M', context: '50%' });
const NADIA = f('nadia', 'nadia', 'Sonnet 5.5', 'working', 5.98, 'Fixed 2 of 3 failing webhook tests. The retry-signature test still fails on 5 s clock skew.', {
  turns: '9', tokens: '8.1M', context: '84%',
  below: [f('wren', 'wren', 'Sonnet 5.5', 'needs', 0.8, 'May I delete the old table?'), f('pia', 'pia', 'Haiku 5.5', 'working', 0.12), f('kai', 'kai', 'Haiku 5.5', 'ended', 0.09)],
});
const INES = f('ines', 'ines', 'Sonnet 5.5', 'waiting', 1.39, 'Draft #3875 is up: idempotency-key table plus migration. Idle until the tests are green.', {
  turns: '4', tokens: 'not measured', context: '46%',
  below: [f('lou', 'lou', 'Haiku 5.5', 'working', 0.2), f('abe', 'abe', 'Haiku 5.5', 'waiting', 0.07)],
});
const ODO = f('odo', 'odo', 'gpt-6.2-sol', 'ended', 0.7, 'Reviewed #3868: 2 nits, 0 blockers. Approved.', { context: 'not measured', tokens: '0.8M' });
const HELPERS = [TOMI, NADIA, INES, ODO];
const ME = f('me', 'mara', 'Opus 5.5', 'working', 8.83, undefined, { turns: '9', tokens: '7.9M', context: '81%' });
const ABOVE = [f('ben', 'ben', 'Opus 5.5', 'working', 0), f('rhea', 'rhea', 'Opus 5.5', 'working', 0)];
const walk = (xs: readonly Ferret[]): Ferret[] => xs.flatMap(x => [x, ...walk(x.below ?? [])]);
const money = (n: number) => `${n < 10 ? '~' : '~'}$${n.toFixed(2)}`;

const CSS = `
html, body { height: auto !important; overflow: visible !important; min-height: 0 !important; }
.po { container-type: inline-size; color: var(--fg); font-family: var(--font-body); font-size: var(--text-sm); padding: 14px 18px 28px; display: grid; gap: 14px; align-content: start; }
.po * { box-sizing: border-box; }
.po h1, .po h2, .po-title { font-family: var(--font-display); }
.po-head { display: flex; flex-wrap: wrap; gap: 4px 14px; align-items: center; border-bottom: 1px solid var(--border); padding-bottom: 8px; color: var(--fg-soft, var(--fg)); }
.po-head .po-title { color: var(--fg); font-size: var(--text-md); font-weight: 700; margin: 0; }
.po-head .grow { flex: 1; }
.po-head .needs { color: var(--warn); font-weight: 700; display: inline-flex; gap: 6px; align-items: center; }
.po-switch { display: inline-flex; border: 1px solid var(--border-strong, var(--border)); border-radius: 999px; overflow: hidden; }
.po-switch span { padding: 3px 12px; font-size: 12px; font-weight: 600; min-height: 28px; display: inline-flex; align-items: center; }
.po-switch .on { background: var(--accent); color: var(--accent-fg, #fff); }
.po-graph { position: relative; display: grid; gap: 22px; justify-items: center; padding: 6px; }
.po-lines { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; z-index: 0; overflow: visible; }
.po-lines path { fill: none; stroke: color-mix(in srgb, var(--fg) 38%, transparent); stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.po-lines .tip { fill: color-mix(in srgb, var(--fg) 38%, transparent); stroke: none; }
.po-graph > :not(.po-lines) { position: relative; z-index: 1; }
.po-ancestors { display: grid; gap: 14px; justify-items: center; }
.po-anc { display: inline-flex; gap: 8px; align-items: baseline; border: 1px solid var(--border); background: var(--surface); border-radius: var(--radius-control, 10px); padding: 5px 12px; font-size: 12px; min-height: 30px; }
.po-me { display: grid; gap: 5px; border: 2px solid var(--accent); border-radius: var(--radius-panel); background: var(--surface); padding: 10px 14px; width: min(100%, 520px); }
.po-me-top { display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: baseline; }
.po-tag { background: var(--accent); color: var(--accent-fg, #fff); border-radius: var(--radius-badge, 999px); font-size: 12px; font-weight: 700; padding: 1px 8px; }
.po-name { font-size: var(--text-md); font-weight: 700; color: var(--fg); }
a.po-name { color: var(--accent-strong, var(--accent)); text-decoration: underline; text-underline-offset: 3px; text-decoration-thickness: 1px; }
.po-model { color: var(--fg-soft, var(--muted)); font-family: var(--font-mono); font-size: 12px; }
.po-state { display: inline-flex; gap: 6px; align-items: center; font-weight: 600; font-size: 12px; white-space: nowrap; }
.po-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--accent); display: inline-block; flex: none; }
[data-tone='needs'] .po-dot { background: var(--warn); }
[data-tone='waiting'] .po-dot { background: transparent; border: 2px solid var(--accent); }
[data-tone='ended'] .po-dot { background: var(--ok); }
.po-facts { margin: 0; color: var(--fg-soft, var(--muted)); font-size: 12px; font-variant-numeric: tabular-nums; line-height: 1.35; }
.po-facts b { color: var(--fg); font-weight: 600; }
.po-band { width: 100%; border-radius: var(--radius-panel); background: color-mix(in srgb, var(--accent-soft, var(--surface-2)) 45%, transparent); padding: 10px 12px 14px; display: grid; gap: 8px; }
.po-band-title { margin: 0; font-size: 12px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; color: var(--accent-strong, var(--accent)); display: flex; gap: 8px; align-items: center; }
.po-band-title span { background: var(--accent); color: var(--accent-fg, #fff); border-radius: 999px; padding: 0 7px; letter-spacing: 0; }
.po-cards { list-style: none; margin: 0; padding: 6px; display: grid; gap: 14px; grid-template-columns: repeat(auto-fit, minmax(236px, 1fr)); align-items: start; }
.po-card { display: grid; gap: 6px; border: 1px solid var(--border-strong, var(--border)); border-radius: var(--radius-panel); background: var(--surface); padding: 10px 12px; min-width: 0; position: relative; }
.po-card-top { display: flex; justify-content: space-between; gap: 8px; align-items: baseline; flex-wrap: wrap; }
.po-said { margin: 0; color: var(--fg); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; line-height: 1.35; }
.po-card[data-tone='needs'] { border: 2px solid var(--warn); background: var(--warn-bg, var(--surface)); }
.po-card[data-tone='needs'] .po-state { color: var(--warn); font-weight: 700; }
.po-card[data-tone='ended'], .po-mini[data-tone='ended'] { background: var(--surface-2); border: 1px dashed var(--border-strong, var(--fg-soft)); }
.po-fold { all: unset; box-sizing: border-box; cursor: pointer; display: inline-flex; gap: 6px; align-items: center; min-height: 32px; padding: 2px 12px 2px 9px; border: 1px solid var(--border-strong, var(--border)); border-radius: 999px; font-size: 12px; font-weight: 600; color: var(--fg); background: var(--surface-2, var(--surface)); justify-self: start; }
.po-fold svg { transition: transform .15s; } .po-fold[aria-expanded='true'] svg { transform: rotate(180deg); }
.po-fold i { width: 8px; height: 8px; border-radius: 50%; background: var(--warn); display: inline-block; }
.po-sub { list-style: none; margin: 8px 0 0 16px; padding: 0 0 0 26px; display: grid; gap: 8px; border-left: 1px solid color-mix(in srgb, var(--fg) 38%, transparent); }
.po-sub > .po-mini::before { content: ''; position: absolute; left: -27px; top: 18px; width: 26px; border-top: 1px solid color-mix(in srgb, var(--fg) 38%, transparent); }
.po-mini { display: grid; gap: 2px; border: 1px solid var(--border-strong, var(--border)); border-radius: var(--radius-control, 10px); background: var(--surface); padding: 6px 10px; position: relative; }
.po-mini[data-tone='needs'] { border: 2px solid var(--warn); background: var(--warn-bg, var(--surface)); }
.po-mini-top { display: flex; gap: 4px 10px; align-items: baseline; flex-wrap: wrap; }
.po-mini-top .po-cost { margin-left: auto; font-size: 12px; font-variant-numeric: tabular-nums; color: var(--fg-soft, var(--muted)); }
.po-mini .po-said { font-size: 12px; -webkit-line-clamp: 1; }
.po-empty { display: grid; justify-items: center; text-align: center; gap: 6px; padding: 16px 8px 8px; color: var(--fg-soft, var(--muted)); }
.po-empty p { margin: 0; max-width: 46ch; } .po-empty b { color: var(--fg); font-size: var(--text-md); font-family: var(--font-display); }
.po-empty svg { color: var(--accent); }
/* LIST: the same cards, one column, indented by who started them; no lines. */
.po[data-view='list'] .po-graph { justify-items: stretch; gap: 8px; padding: 0; }
.po[data-view='list'] .po-ancestors { gap: 6px; justify-items: start; }
.po[data-view='list'] .po-lines { display: none; }
.po[data-view='list'] .po-me { width: 100%; }
.po[data-view='list'] .po-cards { grid-template-columns: minmax(0, 1fr); padding: 0; gap: 10px; }
.po[data-view='list'] .po-band { padding: 8px 0 0 18px; background: none; }
.po[data-view='list'] .po-sub { padding-left: 14px; margin-left: 6px; border-left: 0; }
.po[data-view='list'] .po-sub > .po-mini::before { display: none; }
.po[data-view='list'] .po-cards, .po[data-view='list'] .po-band { max-width: 760px; }
@container (max-width: 520px) {
  .po { padding: 10px 10px 24px; }
  .po-facts, .po-state, .po-model, .po-said, .po-mini .po-said { font-size: 12.5px; }
  .po[data-view='list'] .po-band { padding-left: 10px; }
}
.sheet { display: grid; gap: 26px; padding: 22px; background: #9b9aa8; }
.sheet-row { display: flex; gap: 18px; align-items: flex-start; }
.sheet-cap { font: 600 13px var(--font-body, system-ui); color: #111; margin: 0 0 6px; }
.frame { background: var(--bg); color: var(--fg); border: 1px solid #0004; border-radius: 10px; overflow: hidden; flex: none; font-family: var(--font-body); }
`;

const Chevron = () => (<svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12"><path d="M2 4.5 6 8.5 10 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>);
const State = ({ tone }: { tone: Tone }) => (<span className="po-state" data-tone={tone}><i className="po-dot" />{WORD[tone]}</span>);
const Facts = ({ x }: { x: Ferret }) => (
  <p className="po-facts">turns <b>{x.turns}</b> · tokens <b>{x.tokens}</b> · context <b>{x.context}</b> · <b>{money(x.cost)}</b></p>
);
const needsBelow = (x: Ferret) => (x.below ?? []).some(b => b.tone === 'needs');

function Mini({ x }: { x: Ferret }) {
  return (
    <li className="po-mini" data-node={x.id} data-tone={x.tone}>
      <div className="po-mini-top">
        <a className="po-name" href="#" style={{ fontSize: 'var(--text-sm)' }}>{x.name}</a>
        <State tone={x.tone} />
        <span className="po-model">{x.model}</span>
        <span className="po-cost">{money(x.cost)}</span>
      </div>
      {x.said === undefined ? null : <p className="po-said">“{x.said}”</p>}
    </li>
  );
}
function Card({ x, open, onToggle }: { x: Ferret; open: boolean; onToggle: () => void }) {
  const below = x.below ?? [];
  return (
    <li className="po-card" data-node={x.id} data-tone={x.tone}>
      <div className="po-card-top"><a className="po-name" href="#">{x.name}</a><State tone={x.tone} /></div>
      <span className="po-model">{x.model}</span>
      {x.said === undefined ? null : <p className="po-said">“{x.said}”</p>}
      <Facts x={x} />
      {below.length === 0 ? null : (
        <button aria-expanded={open} className="po-fold" onClick={onToggle} type="button">
          <Chevron />{open ? `Hide ${below.length}` : `${below.length} more below`}
          {!open && needsBelow(x) ? <i title="One of them needs you" /> : null}
        </button>
      )}
      {open && below.length > 0 ? <ul className="po-sub">{below.map(b => <Mini key={b.id} x={b} />)}</ul> : null}
    </li>
  );
}

type Edge = readonly [from: string, to: string, kind: 'down' | 'rail'];
function Lines({ root, edges, deps }: { root: React.RefObject<HTMLDivElement | null>; edges: readonly Edge[]; deps: unknown[] }) {
  const [d, setD] = useState<{ w: number; h: number; paths: string[]; tips: [number, number][] }>({ w: 0, h: 0, paths: [], tips: [] });
  useEffect(() => {
    const el = root.current;
    if (el === null) return undefined;
    const compute = () => {
      const base = el.getBoundingClientRect();
      const box = (id: string, inner?: string) => { const host = el.querySelector(`[data-node="${id}"]`); const n = inner === undefined ? host : host?.querySelector(inner) ?? null; if (n === null) return undefined; const r = n.getBoundingClientRect(); return { l: r.left - base.left, r: r.right - base.left, t: r.top - base.top, b: r.bottom - base.top, cx: (r.left + r.right) / 2 - base.left }; };
      const paths: string[] = []; const tips: [number, number][] = [];
      for (const [a, b, kind] of edges) {
        const p = box(a, kind === 'rail' ? '.po-fold' : undefined); const c = box(b); if (p === undefined || c === undefined) continue;
        if (kind === 'down') {
          const my = (p.b + c.t) / 2;
          paths.push(`M${p.cx} ${p.b} V${my} H${c.cx} V${c.t - 5}`); tips.push([c.cx, c.t]);
        } else {
          const x = p.l + 16;
          paths.push(`M${x} ${p.b} V${(c.t + c.b) / 2} H${c.l - 5}`); tips.push([c.l, (c.t + c.b) / 2]);
        }
      }
      setD({ w: base.width, h: base.height, paths, tips });
    };
    compute();
    const ro = new ResizeObserver(compute); ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line
  }, deps);
  return (
    <svg aria-hidden="true" className="po-lines" viewBox={`0 0 ${d.w} ${d.h}`}>
      {d.paths.map((p, i) => <path d={p} key={i} />)}
      {d.tips.map(([x, y], i) => <path className="tip" d={d.paths[i]?.includes('H') && d.paths[i]!.endsWith(`${y - 5}`) ? `M${x - 4} ${y - 6} L${x} ${y} L${x + 4} ${y - 6} Z` : `M${x - 6} ${y - 4} L${x} ${y} L${x - 6} ${y + 4} Z`} key={`t${i}`} />)}
    </svg>
  );
}

function Page({ state, view, startOpen }: { state: 'folded' | 'open' | 'empty'; view: 'graph' | 'list'; startOpen: boolean }) {
  const [openId, setOpenId] = useState<string | null>(startOpen ? 'nadia' : null);
  const root = useRef<HTMLDivElement>(null);
  const kids = state === 'empty' ? [] : HELPERS;
  const everyone = [ME, ...walk(kids)];
  const needs = everyone.filter(x => x.tone === 'needs').length;
  const total = everyone.reduce((n, x) => n + x.cost, 0);
  const edges: Edge[] = [['ben', 'rhea', 'down'], ['rhea', 'me', 'down'], ...kids.map(k => ['me', k.id, 'down'] as Edge)];
    return (
    <div className="po" data-view={view}>
      <div className="po-head" data-pack-summary="">
        <h1 className="po-title">mara’s family</h1>
        <span>{everyone.length === 1 ? '1 ferret' : `${everyone.length} ferrets`}</span>
        {needs === 0 ? null : <span className="needs"><i className="po-dot" style={{ background: 'var(--warn)' }} />{needs} need you</span>}
        <span>{money(total)} so far</span>
        <span className="grow" />
        <span aria-label="Pack view" className="po-switch" role="group"><span className={view === 'graph' ? 'on' : ''}>Graph</span><span className={view === 'list' ? 'on' : ''}>List</span></span>
      </div>
      <div className="po-graph" ref={root}>
        <Lines deps={[openId, state, view]} edges={edges} root={root} />
        <div className="po-ancestors" aria-label="Started by">
          {ABOVE.map(a => (<span className="po-anc" data-node={a.id} key={a.id}><a className="po-name" href="#" style={{ fontSize: 'var(--text-sm)' }}>{a.name}</a><span className="po-model">started {a.id === 'ben' ? 'rhea' : 'this ferret'}</span></span>))}
        </div>
        <section aria-label="This ferret" className="po-me" data-node="me">
          <div className="po-me-top"><span className="po-tag">You are here</span><span className="po-name">{ME.name}</span><span className="po-model">{ME.model}</span><State tone="working" /></div>
          <Facts x={ME} />
        </section>
        <section aria-label="Started by this ferret" className="po-band">
          <h2 className="po-band-title">Started by this ferret {kids.length === 0 ? null : <span>{kids.length}</span>}</h2>
          {kids.length === 0 ? (
            <div className="po-empty" data-pack-empty="">
              <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="5" r="2.5" /><circle cx="5" cy="19" r="2.5" /><circle cx="19" cy="19" r="2.5" /><path d="M12 7.5V12M12 12l-6 5M12 12l6 5" /></svg>
              <b>No helpers yet</b>
              <p>Pack shows this ferret’s family: who started it and the helpers it starts for parts of its work.</p>
              <p>Each helper shows here with what it last said, how it is doing and what it costs.</p>
              <p>Ask the ferret to split the work. Pack mode, in its Modes menu, must be on.</p>
            </div>
          ) : (
            <ul className="po-cards">
              {kids.map(k => <Card key={k.id} onToggle={() => setOpenId(openId === k.id ? null : k.id)} open={openId === k.id} x={k} />)}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

const Frame = ({ width, mode, state, view, caption }: { width: number; mode: 'light' | 'dark'; state: 'folded' | 'open' | 'empty'; view: 'graph' | 'list'; caption: string }) => (
  <div>
    <p className="sheet-cap">{caption}</p>
    <div className="frame" data-mode={mode} data-palette="watercolour" data-style="paint" data-swatch={`watercolour-${mode}`} style={{ width }}>
      <Page startOpen={state === 'open'} state={state} view={view} />
    </div>
  </div>
);

const sheet = params.get('sheet');
const state = (params.get('state') ?? 'folded') as 'folded' | 'open' | 'empty';
const view = (params.get('view') ?? (window.innerWidth < 700 ? 'list' : 'graph')) as 'graph' | 'list';
const mount = document.getElementById('root');
if (mount !== null)
  createRoot(mount).render(
    <>
      <style>{CSS}</style>
      {sheet === 'light' || sheet === 'dark' ? (
        <div className="sheet">
          {([['folded', 'A. Helpers, deeper ones folded'], ['open', 'B. One branch open (nadia)'], ['empty', 'C. Empty']] as const).map(([s, title]) => (
            <div key={s}>
              <p className="sheet-cap" style={{ fontSize: 16 }}>{title} · {sheet}</p>
              <div className="sheet-row">
                <Frame caption={`1280 Graph ${sheet}`} mode={sheet} state={s} view="graph" width={1280} />
                <Frame caption={`1280 List ${sheet}`} mode={sheet} state={s} view="list" width={1280} />
                <Frame caption={`390 List ${sheet}`} mode={sheet} state={s} view="list" width={390} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <Page startOpen={state === 'open'} state={state} view={view} />
      )}
    </>,
  );
