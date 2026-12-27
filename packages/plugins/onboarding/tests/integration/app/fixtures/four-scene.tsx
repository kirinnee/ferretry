/** THROWAWAY PICTURES: the REAL HavePage (four tiles) and LookingPage, over nothing. Made-up names only. ?case=tiles|looking|failed */
import { LivingBackground } from '@ferretry/app/ui';
import { type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { HavePage } from '../../../../app/features/express/pages.tsx';
import { LookingPage } from '../../../../app/features/express/tools-pages.tsx';
import '../../../../app/features/express/express.css';
import '../../../../app/features/setup-flow/flow.css';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
const scene = params.get('case') ?? 'tiles';
const noop = (): void => undefined;

function Scene(): ReactNode {
  if (scene === 'looking') return <LookingPage onBack={noop} failed={false} onTry={noop} />;
  if (scene === 'failed') return <LookingPage onBack={noop} failed onTry={noop} />;
  return <HavePage onBack={noop} onPick={noop} onElse={noop} onAgent={noop} />;
}
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="fy-sf-root" data-scene-ready="">
      <LivingBackground />
      <Scene />
    </div>,
  );
