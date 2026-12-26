/**
 * The browser entry for "a Needs-you line on a phone" (J15): the REAL `NeedLine` and its Home stylesheet, in the `fy-home` container,
 * with made-up lines: one that only OPENS (a whole row), one that ACTS ("Try again", `data-need-acts`), one marked as an install
 * "Got it" (`data-install-dismiss`) and one with two actions. `window.__pressed` names what a press did.
 *
 *   ?theme=<family>-<mode>   ?style=<pack>
 */
import { createRoot } from 'react-dom/client';
import '../../../src/styles/index.css';
import '../../../src/ui/design-system.css';
import { NeedLine } from '../../../src/home/home-parts.tsx';
import { Button } from '../../../src/ui/primitives.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = params.get('style') ?? 'studio';
const press = (name: string) => () => {
  (window as unknown as { __pressed?: string }).__pressed = name;
};

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="fy-home" style={{ maxWidth: 390 }}>
    <div className="fy-needs">
      <NeedLine
        icon="1"
        title="A question waits for you about the harbour timetable"
        tone="accent"
        why="Your ferret asked it."
      >
        <Button onClick={press('open')}>Answer</Button>
      </NeedLine>
      <NeedLine
        icon="2"
        title="Could not check your requests"
        tone="quiet"
        why="Something may be waiting for you. Try again."
      >
        <Button data-need-acts="" onClick={press('retry')}>
          Try again
        </Button>
      </NeedLine>
      <NeedLine icon="3" title="Add Ferretry to your home screen" tone="quiet" why="It opens faster from there.">
        <Button data-install-dismiss="" onClick={press('got-it')}>
          Got it
        </Button>
      </NeedLine>
      <NeedLine icon="4" title="A new device linked to this computer" tone="warn" why="Was it you?">
        <Button onClick={press('mine')}>That was me</Button>
        <Button onClick={press('remove')}>Remove it</Button>
      </NeedLine>
    </div>
  </div>,
);
