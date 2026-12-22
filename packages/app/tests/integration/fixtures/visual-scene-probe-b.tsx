/** The second tiny scene `visual-scene-helper.visual.test.ts` draws beside the first, to prove one server draws both. */
import { createRoot } from 'react-dom/client';

createRoot(document.getElementById('root') as HTMLElement).render(<h1 data-probe-b>the other scene</h1>);
