// THROWAWAY: rough pictures of Status and the names of logins, drawn into the real app with its own classes. Made-up names only.
const css = `
.mk{display:flex;flex-direction:column;gap:16px;max-width:760px;min-width:0;padding:8px 0 40px}
.mk h2{font-family:var(--font-display);font-weight:700;font-size:26px;line-height:1.15;margin:0;color:var(--fg)}
.mk h3{font-size:15px;font-weight:650;margin:0;color:var(--fg)}
.mk p{margin:0;color:var(--muted);font-size:14px;line-height:1.45}
.mk .card{display:flex;flex-direction:column;gap:12px;border:1px solid var(--border-soft);border-radius:var(--radius-panel);background:var(--panel,var(--surface));padding:16px}
.mk .list{display:flex;flex-direction:column;border:1px solid var(--border-soft);border-radius:var(--radius-panel);background:var(--panel,var(--surface));overflow:hidden}
.mk .r{display:flex;align-items:center;gap:12px;padding:12px 14px;min-height:60px;border-top:1px solid var(--border-soft)}
.mk .r:first-child{border-top:0}
.mk .r>.t{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.mk .r b{font-size:15px;font-weight:650;color:var(--fg);overflow-wrap:anywhere}
.mk .r span.s{font-size:13.5px;color:var(--muted);overflow-wrap:anywhere}
.mk .i{width:34px;height:34px;flex:none;border-radius:10px;display:grid;place-items:center;font-weight:700;font-size:13px;background:color-mix(in srgb,var(--accent) 14%,transparent);color:var(--accent)}
.mk .top{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap}
.mk .big{font-size:56px;font-weight:700;line-height:1;color:var(--fg);font-variant-numeric:tabular-nums}
.mk .big small{font-size:18px;font-weight:600;color:var(--muted);margin-left:8px}
.mk .side{display:flex;flex-direction:column;gap:4px;font-size:14px;color:var(--fg)}
.mk .side span{color:var(--muted);font-size:13.5px}
.mk .track{height:12px;border-radius:99px;background:color-mix(in srgb,var(--fg) 10%,transparent);overflow:hidden}
.mk .track.sm{height:8px}
.mk .fill{height:100%;border-radius:99px;background:var(--accent)}
.mk .fill.warn{background:var(--warn)}
.mk .fill.err{background:var(--err)}
.mk .plan{display:grid;grid-template-columns:150px 1fr 56px;align-items:center;gap:12px;font-size:14px}
.mk .plan b{font-weight:650;color:var(--fg)}
.mk .plan .n{text-align:right;font-weight:700;font-variant-numeric:tabular-nums}
.mk .plan .none{grid-column:2/4;color:var(--muted);font-size:13.5px}
.mk .tag{display:inline-block;font-size:12px;font-weight:650;line-height:1;padding:4px 8px;border-radius:99px;background:color-mix(in srgb,var(--accent) 13%,transparent);color:var(--accent);white-space:nowrap}
.mk .tag.q{background:transparent;border:1px solid var(--border-soft);color:var(--muted);font-weight:550}
.mk .tags{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.mk .nm{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.mk .small{font-size:12.5px;color:var(--muted);font-weight:500}
.mk .two2{display:grid;grid-template-columns:1fr 1fr;gap:10px 18px;width:100%}
.mk .u{display:grid;grid-template-columns:46px 1fr 40px;align-items:center;gap:8px;font-size:13px;color:var(--muted)}
.mk .u b{color:var(--fg);text-align:right;font-variant-numeric:tabular-nums}
.mk .q{font-size:13.5px;color:var(--muted)}
.mk .ok{color:var(--ok,var(--success,var(--accent)));font-weight:700}
.mk .row3{display:grid;grid-template-columns:1fr auto auto;gap:6px 14px;align-items:center;padding:8px 0;border-top:1px solid var(--border-soft);font-size:14px}
.mk .row3:first-of-type{border-top:0}
.mk .kt-btn{flex:none}
.mk .cardlink{display:flex;flex-direction:column;gap:10px;border:1px solid var(--border-soft);border-radius:var(--radius-panel);background:var(--panel,var(--surface));padding:14px 16px}
.mk .cardlink .head{display:flex;justify-content:space-between;align-items:baseline;gap:10px}
.mk .tabs{display:flex;gap:18px;border-bottom:1px solid var(--border-soft)}
.mk .tabs span{padding:8px 0;font-size:14px;color:var(--muted);font-weight:550}
.mk .tabs span.on{color:var(--fg);border-bottom:2px solid var(--accent)}
.mk .trio{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
.mk .trio .card{padding:12px;gap:4px}
.mk .trio .card b{font-size:22px}
.mk .cli{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13.5px;font-weight:600;color:var(--fg)}
.mk .cols{display:flex;gap:8px 10px;flex-wrap:wrap;align-items:center}
.mk .dot{color:var(--muted)}
@media(max-width:600px){.mk .plan{grid-template-columns:92px 1fr 48px}.mk .two2{grid-template-columns:1fr}.mk .big{font-size:48px}.mk .trio{grid-template-columns:1fr}.mk .r{flex-wrap:wrap}.mk .r>.t{flex-basis:170px}}
`;
const btn = (words: string, kind = 'secondary'): string => `<button type="button" class="kt-btn" data-variant="${kind}">${words}</button>`;
const bar = (pct: number, tone = '', small = false): string => `<div class="track${small ? ' sm' : ''}"><div class="fill ${tone}" style="width:${pct}%"></div></div>`;
const tone = (p: number): string => (p <= 10 ? 'err' : p <= 25 ? 'warn' : '');
const plan = (name: string, pct: number | null, extra = ''): string =>
  pct === null
    ? `<div class="plan"><b>${name}</b><span class="none">${extra}</span></div>`
    : `<div class="plan"><b>${name}</b>${bar(pct, tone(pct))}<span class="n">${pct}%</span></div>`;
const tag = (words: string, quiet = false): string => `<span class="tag${quiet ? ' q' : ''}">${words}</span>`;
// a login row on Status: email, plan tag, then 5 h and week
const login = (email: string, plantag: string, size: string, five: number | null, week: number | null, more = '', quiet = ''): string => {
  const use =
    five === null && week === null
      ? `<span class="q">${more}</span>`
      : `<div class="two2"><div class="u"><span>5 h</span>${bar(five ?? 0, tone(five ?? 100), true)}<b>${five}%</b></div><div class="u"><span>Week</span>${bar(week ?? 0, tone(week ?? 100), true)}<b>${week}%</b></div></div>`;
  return `<div class="r" style="align-items:flex-start;flex-direction:column;gap:8px"><div class="nm"><b>${email}</b>${tag(plantag)}${size === '' ? '' : `<span class="small">${size}</span>`}${quiet === '' ? '' : tag(quiet, true)}</div>${use}</div>`;
};

const statusBody = `
<div class="top"><h2>Status</h2><span class="q">Read 2 min ago · ${btn('Check now')}</span></div>
<p>What do you have left? Insights shows what you used.</p>
<div class="card">
  <div class="top"><div class="big">48%<small>left</small></div>
  <div class="side"><b>Next: +14 % at 4:10 PM</b><span>1 of 8 logins refills</span><span>Back today: +6 % (2 logins)</span></div></div>
  ${bar(48)}
  <p class="q">The mean of 6 logins, each counted the same. Plans differ in size, so this is a guide, not an exact amount. Not counted: 2 that do not tell us (Antigravity, Kiro).</p>
</div>
<h3>By plan</h3>
<div class="card">
${plan('Claude', 53)}${plan('ChatGPT', 55)}${plan('Gemini', 48)}${plan('Antigravity', null, 'Does not tell us')}${plan('GLM Coding Plan', 22)}${plan('Kiro', null, 'Does not tell us')}
</div>
<h3>Logins</h3>
<div class="list">
${login('anna@studio.example', 'Claude', 'Max', 80, 71)}
${login('anna@work.example', 'Claude', 'Team', 60, 71, '', 'Studio Co')}
${login('anna@work.example', 'Claude', 'Team', 20, 18, '', 'Work Ltd')}
${login('anna@studio.example', 'ChatGPT', 'Plus', 55, 55)}
${login('bea@work.example', 'Gemini', 'Pro', 48, 48)}
${login('bea@work.example', 'Antigravity', '', null, null, 'Does not tell us')}
${login('studio GLM key', 'GLM Coding Plan', '', 22, 22)}
${login('anna@studio.example', 'Kiro', '', null, null, 'Does not tell us')}
</div>`;

export const PAGES: Record<string, string> = {
  status: statusBody,
};
export const MOCK_CSS = css;
export const PARTS = { btn, bar, plan, tag, login, tone };

// ---- more pages ----
const iconBox = (mark: string): string => `<span class="i">${mark}</span>`;
// a runtime row: CLI name, agent, account, model quiet
const rt = (cli: string, agent: string, account: string, model: string, action = "", radio: "" | "on" | "off" = ""): string =>
  `<div class="r rt">${radio === "" ? "" : `<span class="radio${radio === "on" ? " on" : ""}"></span>`}<span class="t"><span class="l1"><span class="cli">${cli}</span><span class="mdl">${model}</span></span><span class="s">${agent}<span class="dot"> · </span>${account}</span></span>${action}</div>`;
const agentHead = (mark: string, name: string, says: string, action: string): string =>
  `<div class="r">${iconBox(mark)}<span class="t"><b>${name}</b><span class="s">${says}</span></span>${action}</div>`;

PAGES.home = `<div class="cardlink">
  <div class="head"><h3>Status</h3><span class="q">Read 2 min ago</span></div>
  <div class="top"><div class="big" style="font-size:40px">48%<small>left</small></div><div class="side"><b>Next: +14 % at 4:10 PM</b><span>1 of 8 logins refills</span></div></div>
  ${bar(48)}
  <div class="top"><span class="q">Mean of 6 logins · 2 do not tell us</span>${btn('Open Status', 'primary')}</div>
</div>`;

PAGES.logins = `<p>One row for each sign-in or key. The email is its name; the tag says which plan it is.</p>
<div class="list">
<div class="r"><span class="t"><span class="nm"><b>anna@studio.example</b>${tag('Claude')}<span class="small">Max</span></span><span class="s">Used by 2 agents · signed in</span></span>${btn('Open')}</div>
<div class="r"><span class="t"><span class="nm"><b>anna@work.example</b>${tag('Claude')}<span class="small">Team</span>${tag('Studio Co', true)}</span><span class="s">Used by 1 agent · same email as the next row, another organisation</span></span>${btn('Open')}</div>
<div class="r"><span class="t"><span class="nm"><b>anna@work.example</b>${tag('Claude')}<span class="small">Team</span>${tag('Work Ltd', true)}</span><span class="s">Used by 1 agent</span></span>${btn('Open')}</div>
<div class="r"><span class="t"><span class="nm"><b>anna@studio.example</b>${tag('ChatGPT')}<span class="small">Plus</span><span class="small">“my laptop”</span></span><span class="s">Used by 1 agent · a name you gave it, kept small</span></span>${btn('Open')}</div>
<div class="r"><span class="t"><span class="nm"><b>bea@work.example</b>${tag('Gemini')}<span class="small">Pro</span></span><span class="s">Used by 1 agent</span></span>${btn('Open')}</div>
<div class="r"><span class="t"><span class="nm"><b>bea@work.example</b>${tag('Antigravity')}</span><span class="s">Antigravity does not tell us how much is left. No bar.</span></span>${btn('Open')}</div>
<div class="r"><span class="t"><span class="nm"><b>studio GLM key</b>${tag('GLM Coding Plan')}</span><span class="s">A key, so no email. Its own name, made once · used by 2 agents</span></span>${btn('Open')}</div>
</div>
<div class="bar2">${btn('Add a login', 'primary')}</div>`;

PAGES.agents = `<p>What your ferrets run on, on studio. Each row: what you type, the agent, the account.</p>
<div class="list">
${agentHead('C', 'Claude Code', 'Anthropic · 3 here', btn('Add'))}
${rt('claude-ernest', 'Claude Code', 'anna@studio.example', 'Opus 5.6', btn('Open'))}
${rt('claude-work', 'Claude Code', 'anna@work.example', 'Sonnet 5.5', btn('Open'))}
${rt('claude-glm', 'Claude Code', 'studio GLM key', 'GLM-5.4', btn('Open'))}
${agentHead('X', 'Codex', 'OpenAI · 1 here', btn('Add'))}
${rt('codex-anna', 'Codex', 'anna@studio.example', 'GPT-6.2 Sol', btn('Open'))}
${agentHead('A', 'Antigravity', 'Google · 1 here', btn('Add'))}
${rt('agy-bea', 'Antigravity', 'bea@work.example', 'Gemini 4 Neon', btn('Open'))}
${agentHead('K', 'Kiro', 'Sign in with your AWS, Google or GitHub account', btn('Add'))}
</div>`;

PAGES.newferret = `<div class="f2"><div class="list">
${rt('claude-ernest', 'Claude Code', 'anna@studio.example', 'Opus 5.6', '', 'on')}
${rt('claude-work', 'Claude Code', 'anna@work.example', 'Sonnet 5.5', '', 'off')}
${rt('claude-glm', 'Claude Code', 'studio GLM key', 'GLM-5.4', '', 'off')}
${rt('codex-anna', 'Codex', 'anna@studio.example', 'GPT-6.2 Sol', '', 'off')}
${rt('agy-bea', 'Antigravity', 'bea@work.example', 'Gemini 4 Neon', '', 'off')}
</div></div>`;

PAGES.picker = `<div class="f2"><div class="in2 rt"><span class="t"><span class="l1"><span class="cli">claude-ernest</span><span class="mdl">Opus 5.6</span></span><span class="s">Claude Code · anna@studio.example</span></span><span>▴</span></div>
<div class="list pop">
${rt('claude-ernest', 'Claude Code', 'anna@studio.example', 'Opus 5.6', '', 'on')}
${rt('claude-work', 'Claude Code', 'anna@work.example', 'Sonnet 5.5', '', 'off')}
${rt('claude-glm', 'Claude Code', 'studio GLM key', 'GLM-5.4', '', 'off')}
${rt('codex-anna', 'Codex', 'anna@studio.example', 'GPT-6.2 Sol', '', 'off')}
${rt('agy-bea', 'Antigravity', 'bea@work.example', 'Gemini 4 Neon', '', 'off')}
</div></div>`;

export const CSS2 = `
.mk .radio{width:18px;height:18px;border-radius:50%;border:2px solid var(--border);flex:none}
.mk .radio.on{border-color:var(--accent);box-shadow:inset 0 0 0 3px var(--bg);background:var(--accent)}
.mk .f2{display:flex;flex-direction:column;gap:8px}
.mk .in2{display:flex;align-items:center;justify-content:space-between;gap:10px;border:1px solid var(--border);border-radius:var(--radius-input);background:var(--bg);padding:8px 12px;min-height:52px}
.mk .in2 .t{flex:1;display:flex;flex-direction:column;gap:3px;min-width:0}
.mk .in2 .s{font-size:13.5px;color:var(--muted)}
.mk .pop{box-shadow:0 8px 24px color-mix(in srgb,var(--fg) 16%,transparent)}
.mk .bar2{display:flex;justify-content:flex-end;gap:10px}
.mk .rt .cols{gap:8px 10px}
.mk .callout{position:fixed;z-index:9999;background:var(--accent);color:var(--bg);font-size:12px;font-weight:700;padding:3px 8px;border-radius:6px;pointer-events:none}
`;

export const CSS3 = `
.mk .rt .l1{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
.mk .rt .mdl{font-size:13px;color:var(--muted);white-space:nowrap}
`;


PAGES.homecard = `<div class="hch"><span class="hd">Status</span><span class="lk">Open</span></div>
<div class="top"><div class="big" style="font-size:36px">48%<small>left</small></div><span class="q">Read 2 min ago</span></div>
${bar(48)}
<div class="side"><b>Next: +14 % at 4:10 PM</b><span>1 of 8 logins refills</span><span>Mean of 6 logins · 2 do not tell us</span></div>`;
export const CSS4 = `
.mk .hch{display:flex;justify-content:space-between;align-items:baseline}
.mk .hd{font-family:var(--font-display);font-weight:700;font-size:17px;color:var(--fg)}
.mk .lk{font-size:13px;font-weight:650;color:var(--accent)}
`;
export const MOCK_CSS_ALL = css + CSS2 + CSS3 + CSS4;
