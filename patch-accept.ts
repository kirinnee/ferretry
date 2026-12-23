// THROWAWAY probe (never merged): logs every 429 with who holds the place and for how long, and every ferret-chat refusal.
import { readFileSync, writeFileSync } from 'node:fs';
const f = 'packages/plugins/voice/daemon/lib/stream/accept.ts';
let s = readFileSync(f, 'utf8');
const r = (a: string, b: string): void => { if (!s.includes(a)) throw new Error(`missing anchor: ${a.slice(0, 60)}`); s = s.replace(a, () => b); };
r('export function voiceStreamAccept(', "const PROBE = new Map<string, { stream: string; at: number }>();\nexport function voiceStreamAccept(");
r("    const verdict = registry.wouldAdmit(device);\n", "    const verdict = registry.wouldAdmit(device);\n    if (verdict !== 'ok') deps.log.info('voice.stream.refused', { verdict, device: device.slice(0, 8), holders: [...PROBE.entries()].map(([d, h]) => ({ device: d.slice(0, 8), stream: h.stream, ageMs: Date.now() - h.at })) });\n");
r("      const slot = registry.admit(device);\n", "      const slot0 = registry.admit(device);\n      const slot = slot0.ok ? { ok: true as const, release: () => { const heldMs = Date.now() - (PROBE.get(device)?.at ?? Date.now()); PROBE.delete(device); slot0.release(); deps.log.info('voice.stream.slot_released', { stream: streamId, heldMs }); } } : slot0;\n      if (slot0.ok) { PROBE.set(device, { stream: streamId, at: Date.now() }); deps.log.info('voice.stream.slot_taken', { stream: streamId, device: device.slice(0, 8) }); }\n");
r("claimFerret: ferret => registry.claimFerret(ferret),", "claimFerret: ferret => { const got = registry.claimFerret(ferret); if (got === undefined) deps.log.info('voice.stream.ferret_busy', { stream: streamId, ferret, holders: [...PROBE.entries()].map(([d, h]) => ({ stream: h.stream, ageMs: Date.now() - h.at })) }); return got; },");
writeFileSync(f, s);
console.log('patched accept.ts');
