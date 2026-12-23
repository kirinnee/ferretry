// SCRATCH: run from the fixtures folder: adds ?rows=N, ?chat=long and ?dialogToggle=1 to the scratch scene (idempotent)
import { readFileSync, writeFileSync } from 'node:fs';
const f = 'zz-paint-scene.tsx';
let s = readFileSync(f, 'utf8');
const must = (a: string, b: string) => {
  if (!s.includes(a)) throw new Error('missing: ' + a);
  s = s.replace(a, b);
};
if (!s.includes('WANT_ROWS')) {
  must(`import { createRoot } from 'react-dom/client';`, `import { createRoot } from 'react-dom/client';\nimport { useState } from 'react';`);
  must(
    `const scene = {`,
    `/** SPEED SCRATCH: ?rows=N clones the six invented ferrets up to N distinct invented rows. */
const WANT_ROWS = Number(params.get('rows') ?? '0');
const manyFerrets = (): typeof FERRETS =>
  WANT_ROWS <= FERRETS.length
    ? FERRETS
    : [
        ...FERRETS,
        ...Array.from({ length: WANT_ROWS - FERRETS.length }, (_, i) => {
          const base = FERRETS[i % FERRETS.length] as (typeof FERRETS)[number];
          const n = i + FERRETS.length + 1;
          return { ...base, id: \`\${base.id}-\${n}\`, name: \`\${base.id}-\${n}\`, title: \`\${base.title} (\${n})\` };
        }),
      ];
const scene = {`,
  );
  must(`const live = FERRETS.map(`, `const live = manyFerrets().map(`);
}
if (!s.includes('ToggleDialog')) {
  must(`      {params.get('dialog') === '1' ? (`, `      {params.get('dialogToggle') === '1' ? <ToggleDialog /> : null}\n      {params.get('dialog') === '1' ? (`);
  s += `
function ToggleDialog() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button data-speed-open onClick={() => setOpen(true)} style={{ position: 'fixed', right: 8, bottom: 8, zIndex: 5, padding: 12 }} type="button">Open dialog</button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Stop this ferret?" closeLabel="Close" footer={<><Button variant="secondary">Keep working</Button><Button variant="primary">Stop it</Button></>}>
        <p>Mika is part way through the rate limit work. Its notes stay, and you can wake it again later.</p>
      </Dialog>
    </>
  );
}
`;
}
if (!s.includes('LONG_CHAT')) {
  must(
    `landingConversationSync(runtime, ROWS_BY_FERRET);`,
    `/** SPEED SCRATCH: ?chat=long repeats mika's invented conversation 14 times (ids renamed) so the chat has something to scroll. */
const LONG_CHAT = params.get('chat') === 'long';
const rowsFor: Record<string, readonly object[]> = LONG_CHAT
  ? {
      ...ROWS_BY_FERRET,
      mika: Array.from({ length: 14 }, (_, k) =>
        (ROWS_BY_FERRET.mika ?? []).map((r, i) => {
          const row = r as { id: string; tool?: { id: string } };
          return { ...row, id: \`\${row.id}-\${k}\`, version: { epoch: 1, seq: k * 100 + i + 1 }, ...(row.tool === undefined ? {} : { tool: { ...row.tool, id: \`\${row.tool.id}-\${k}\` } }) };
        }),
      ).flat(),
    }
  : ROWS_BY_FERRET;
landingConversationSync(runtime, rowsFor);`,
  );
}
writeFileSync(f, s);
