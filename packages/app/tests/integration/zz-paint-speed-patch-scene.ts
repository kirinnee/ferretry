import { readFileSync, writeFileSync } from 'node:fs';
const f = 'zz-paint-scene.tsx';
let s = readFileSync(f, 'utf8');
const must = (a: string, b: string) => { if (!s.includes(a)) throw new Error('missing: ' + a); s = s.replace(a, b); };
must(`import { createRoot } from 'react-dom/client';`, `import { createRoot } from 'react-dom/client';\nimport { useState } from 'react';`);
must(`const scene = {`, `/** SPEED SCRATCH: ?rows=N clones the six invented ferrets up to N distinct invented rows. */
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
const scene = {`);
must(`const live = FERRETS.map(`, `const live = manyFerrets().map(`);
must(`      {params.get('dialog') === '1' ? (`, `      {params.get('dialogToggle') === '1' ? <ToggleDialog /> : null}\n      {params.get('dialog') === '1' ? (`);
s += `
/** SPEED SCRATCH: the app's real Dialog, opened by a small fixed button and closed by its own Close button. */
function ToggleDialog() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        data-speed-open
        onClick={() => setOpen(true)}
        style={{ position: 'fixed', right: 8, bottom: 8, zIndex: 5, padding: 12 }}
        type="button"
      >
        Open dialog
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Stop this ferret?"
        closeLabel="Close"
        footer={
          <>
            <Button variant="secondary">Keep working</Button>
            <Button variant="primary">Stop it</Button>
          </>
        }
      >
        <p>Mika is part way through the rate limit work. Its notes stay, and you can wake it again later.</p>
      </Dialog>
    </>
  );
}
`;
writeFileSync(f, s);
