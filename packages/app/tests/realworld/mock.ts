// THROWAWAY: rough pictures of "Coding agents", drawn into the real app's settings page with the app's own classes. Made-up names only.
const css = `
.mk{display:flex;flex-direction:column;gap:14px;max-width:760px;min-width:0;padding-bottom:40px}
.mk h2{font-family:var(--font-display);font-weight:700;font-size:26px;line-height:1.15;margin:0;color:var(--fg)}
.mk h3{font-size:15px;font-weight:650;margin:0;color:var(--fg)}
.mk p{margin:0;color:var(--muted);font-size:14px;line-height:1.45}
.mk .list{display:flex;flex-direction:column;border:1px solid var(--border-soft);border-radius:var(--radius-panel);background:var(--panel,var(--surface));overflow:hidden}
.mk .r{display:flex;align-items:center;gap:12px;padding:12px 14px;min-height:60px;border-top:1px solid var(--border-soft)}
.mk .r:first-child{border-top:0}
.mk .r>.t{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.mk .r b{font-size:15px;font-weight:650;color:var(--fg)}
.mk .r span.s{font-size:13.5px;color:var(--muted);overflow-wrap:anywhere}
.mk .i{width:34px;height:34px;flex:none;border-radius:10px;display:grid;place-items:center;font-weight:700;font-size:13px;background:color-mix(in srgb,var(--accent) 14%,transparent);color:var(--accent)}
.mk .sub{padding-left:60px;background:color-mix(in srgb,var(--fg) 2.5%,transparent)}
.mk .ok{color:var(--ok,var(--success,var(--accent)));font-weight:700;width:18px;flex:none;text-align:center}
.mk .radio{width:18px;height:18px;border-radius:50%;border:2px solid var(--border);flex:none}
.mk .radio.on{border-color:var(--accent);box-shadow:inset 0 0 0 3px var(--bg);background:var(--accent)}
.mk .f{display:flex;flex-direction:column;gap:6px}
.mk .two{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.mk .in{display:flex;align-items:center;justify-content:space-between;border:1px solid var(--border);border-radius:var(--radius-input);background:var(--bg);min-height:44px;padding:0 12px;font-size:15px;color:var(--fg)}
.mk .bar{display:flex;gap:10px;justify-content:flex-end;align-items:center;flex-wrap:wrap}
.mk .r b.m{font-family:var(--font-mono);font-size:14px}.mk .r span.q2{font-size:12.5px;opacity:.85}
.mk .q{font-size:13.5px;color:var(--muted)}
.mk .kt-btn{flex:none}
@media(max-width:600px){.mk .two{grid-template-columns:1fr}.mk .sub{padding-left:14px}.mk .bar>.kt-btn[data-variant=primary]{flex:1}.mk .r{flex-wrap:wrap}.mk .r>.t{flex-basis:170px}}
`;
const btn = (words: string, kind = 'secondary'): string => `<button type="button" class="kt-btn" data-variant="${kind}">${words}</button>`;
const row = (mark: string, name: string, says: string, action: string): string =>
  `<div class="r"><span class="i">${mark}</span><span class="t"><b>${name}</b><span class="s">${says}</span></span>${action}</div>`;
const sub = (name: string, says: string, model: string): string =>
  `<div class="r sub"><span class="t"><b class="m">${name}</b><span class="s">${says}</span><span class="s q2">${model}</span></span>${btn('Open')}</div>`;
const pick = (on: boolean, name: string, says: string, action = ''): string =>
  `<div class="r"><span class="radio${on ? ' on' : ''}"></span><span class="t"><b>${name}</b><span class="s">${says}</span></span>${action}</div>`;
const head = (back: string, title: string, says: string): string =>
  `${back === '' ? '' : `<p>← ${back}</p>`}<div class="f"><h2>${title}</h2><p>${says}</p></div>`;

export const PAGES: Record<string, string> = {
  '1-agents': `<p>What your ferrets run on, on studio. You can add each one more than once, with the same account or another.</p>
<div class="list">
${row('C', 'Claude Code', 'Anthropic · 2 here', btn('Add'))}${sub('claude-anna', 'Claude Code · anna@studio.example', 'Opus 5.6')}${sub('claude-work', 'Claude Code · anna@work.example', 'Sonnet 5.5')}
${row('X', 'Codex', 'OpenAI · 1 here', btn('Add'))}${sub('codex-anna', 'Codex · anna@studio.example', 'GPT-6.2 Sol')}
${row('A', 'Antigravity', 'Google · 1 here', btn('Add'))}${sub('antigravity', 'Antigravity · anna@studio.example', 'Gemini 4 Neon')}
${row('K', 'Kiro', 'Sign in with your AWS, Google or GitHub account', btn('Add'))}
${row('O', 'OpenCode', 'Works with your GLM key', btn('Add'))}
${row('F', 'Ferretry Free', 'Asks nothing before it acts. Works with your GLM key', btn('Add'))}
${row('S', 'Ferretry Strict', 'Asks before risky steps. Works with your GLM key', btn('Add'))}
${row('G', 'GitHub Copilot', 'Needs a GitHub token, or works with your GLM key', btn('Add'))}
${row('D', 'DeepSeek dsh', 'Needs a DeepSeek key', btn('Add'))}
</div>`,
  '2-add': `${head('Coding agents', 'Add Antigravity', 'Google’s coding agent. It is installed on studio.')}
<div class="f"><h3>Which account?</h3><div class="list">
${pick(true, 'anna@studio.example', 'Signed in already. Google · used by antigravity')}
${pick(false, 'Another Google account', 'Opens a Google page; you come back here', btn('Sign in'))}
</div><p>antigravity and antigravity-2 will both use anna@studio.example and share its limits.</p></div>
<div class="two"><div class="f"><h3>Name</h3><div class="in">antigravity-2</div></div>
<div class="f"><h3>Model</h3><div class="in"><span>Gemini 4 Neon</span><span>▾</span></div></div></div>
<p>A new ferret starts with this model. You can change it in every chat.</p>
<div class="list"><div class="r"><span class="t"><b>Instructions, skills, settings</b><span class="s">The usual ones of studio</span></span><span class="q">▸</span></div></div>
<div class="bar">${btn('Cancel')}${btn('Add Antigravity', 'primary')}</div>`,
  '2b-sign-in': `${head('Coding agents', 'Add Kiro', 'Amazon’s coding agent. It will be installed on studio first: 1 minute.')}
<div class="list"><div class="r"><span class="ok">✓</span><span class="t"><b>Installed</b><span class="s">Version 3.11.1</span></span></div>
<div class="r"><span class="i">1</span><span class="t"><b>Open the sign-in page</b><span class="s">AWS, Google or GitHub account. Press Allow there</span></span>${btn('Copy link')}${btn('Open')}</div>
<div class="r"><span class="i">2</span><span class="t"><b>Come back here</b><span class="s">This line ticks itself when Kiro is signed in</span></span></div></div>
<div class="two"><div class="f"><h3>Name</h3><div class="in">Kiro</div></div>
<div class="f"><h3>Model</h3><div class="in"><span>Auto (Kiro picks)</span><span>▾</span></div></div></div>
<div class="bar"><span class="q">Sign in first.</span>${btn('Cancel')}${btn('Add Kiro', 'primary')}</div>`,
  '3-done': `${head('Coding agents', 'antigravity-2 is ready', 'Antigravity · anna@studio.example · Gemini 4 Neon')}
<div class="list"><div class="r"><span class="ok">✓</span><span class="t"><b>Installed</b><span class="s">Version 1.5.32</span></span></div>
<div class="r"><span class="ok">✓</span><span class="t"><b>Signed in</b><span class="s">anna@studio.example, shared with antigravity</span></span></div>
<div class="r"><span class="ok">✓</span><span class="t"><b>Model</b><span class="s">Gemini 4 Neon, from Antigravity’s own list</span></span></div></div>
<div class="bar">${btn('Add another')}${btn('Start a ferret', 'primary')}</div>`,
  '4-models': `${head('Antigravity', 'Model', 'What a new ferret starts with. The list comes from Antigravity, for anna@studio.example.')}
<div class="list">
${pick(true, 'Gemini 4 Neon', 'Google’s own start model for paid plans')}
${pick(false, 'Gemini 4 Carbon', 'Thinking: low, medium, high')}
${pick(false, 'Gemini Helium', 'Google’s own start model for free plans')}
${pick(false, 'Gemini 4 Hydrogen', 'Thinking: low to extra')}
${pick(false, 'Claude Opus 5.5', 'Thinking: low to max')}
${pick(false, 'Claude Sonnet 5.5', 'Thinking')}
</div><p>Read from Antigravity 2 minutes ago. The same list stands in New ferret and in a running chat.</p>
<div class="bar">${btn('Read again')}</div>`,
  '5-account': `${head('Accounts', 'GLM key', 'Z.ai · one key, made once. All agents that use it share its limits.')}
<div class="f"><h3>Used by</h3><div class="list">${row('C', 'claude-glm', 'Claude Code · GLM-5.4', btn('Open'))}</div></div>
<div class="f"><h3>Use it with</h3><div class="list">
${row('O', 'OpenCode', 'GLM-5.4', btn('Add'))}${row('F', 'Ferretry Free', 'GLM-5.4', btn('Add'))}${row('S', 'Ferretry Strict', 'GLM-5.4', btn('Add'))}${row('G', 'GitHub Copilot', 'GLM-5.4', btn('Add'))}
</div><p class="q">Not with Antigravity, Kiro and dsh: they take only their maker’s own account or key. Not with Codex yet.</p></div>`,
};
export const MOCK_CSS = css;
