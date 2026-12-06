/**
 * The browser entry for the Onboarding button system (O2, design §3): every variant x size x state of `Button` on the real tokens,
 * plus the three old names (`outline` / `ghost` / `danger`) the O9 sweep deletes, and a stepper-like row for the one-primary check.
 *
 *   ?style=<style id>&palette=<palette id>&mode=light|dark   (the three attributes the whole app themes by)
 *   ?scene=matrix|row|sheet
 */
import { createRoot } from 'react-dom/client';
import { Button } from '../../../src/ui/primitives.tsx';

const params = new URLSearchParams(window.location.search);
const root = document.documentElement;
root.setAttribute('data-style', params.get('style') ?? 'studio');
root.setAttribute('data-palette', params.get('palette') ?? 'studio');
root.setAttribute('data-mode', params.get('mode') === 'dark' ? 'dark' : 'light');
const scene = params.get('scene') ?? 'matrix';

const VARIANTS = ['primary', 'secondary', 'quiet', 'destructive', 'destructive-quiet'] as const;
const SIZES = ['sm', 'md', 'lg'] as const;

const Matrix = () => (
  <div className="mx-auto flex max-w-[1100px] flex-col gap-4 p-4" data-case="matrix">
    {VARIANTS.map(variant => (
      <section key={variant} className="flex flex-col gap-2" data-variant-row={variant}>
        <h2 className="m-0 text-ui text-muted">{variant}</h2>
        {SIZES.map(size => (
          <div key={size} className="flex flex-wrap items-center gap-3" data-size-row={size}>
            <Button variant={variant} size={size} data-state="rest">
              Continue
            </Button>
            <Button variant={variant} size={size} disabled data-state="disabled">
              Continue
            </Button>
            <Button variant={variant} size={size} busy busyLabel="Connecting…" data-state="busy">
              Connect
            </Button>
            <Button
              variant={variant}
              size={size}
              icon={<svg width="16" height="16" aria-hidden="true" />}
              data-state="icon"
            >
              With icon
            </Button>
          </div>
        ))}
      </section>
    ))}
    <section className="flex flex-col gap-2" data-variant-row="aliases">
      <h2 className="m-0 text-ui text-muted">old names (deleted by O9)</h2>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" data-alias="outline">
          outline
        </Button>
        <Button variant="ghost" data-alias="ghost">
          ghost
        </Button>
        <Button variant="danger" data-alias="danger">
          danger
        </Button>
        <button type="button" disabled data-plain="disabled">
          plain
        </button>
      </div>
    </section>
  </div>
);

/** A step page's answer row: a status line carrying the reason, a quiet alternative and the one primary. */
const Row = () => (
  <div className="mx-auto flex max-w-[600px] flex-col gap-3 p-4" data-case="row">
    <div className="flex flex-wrap items-center gap-3" data-sample="disabled">
      <Button variant="quiet" size="lg">
        Skip to Home
      </Button>
      <Button variant="primary" size="lg" disabled reason="Say what it should do">
        Start ferret
      </Button>
    </div>
  </div>
);

/** A compact sheet for the contact sheet: each variant at lg, then md at rest, disabled and busy. */
const Sheet = () => (
  <div className="flex flex-col gap-3 p-3" data-case="sheet">
    {VARIANTS.map(variant => (
      <div key={variant} className="flex flex-wrap items-center gap-2">
        <Button variant={variant} size="lg">
          {variant}
        </Button>
        <Button variant={variant}>Rest</Button>
        <Button variant={variant} disabled>
          Disabled
        </Button>
        <Button variant={variant} busy busyLabel="Working…">
          Busy
        </Button>
      </div>
    ))}
  </div>
);

const mountPoint = document.getElementById('root');
if (mountPoint === null) throw new Error('the scene page has no #root');
createRoot(mountPoint).render(scene === 'row' ? <Row /> : scene === 'sheet' ? <Sheet /> : <Matrix />);
