import { useEffect, useSyncExternalStore } from 'react';
import { useShell } from './context.tsx';
import { thisBuildTryBanner } from './try-banner.ts';
import './try-banner.css';

/**
 * The red "TEST INSTANCE · PR n" strip, on every page of a try app or of an app connected to a try daemon. A STATIC region,
 * not a live one: it is there from the first paint and is never announced again. The shell pays its height at the top
 * (`--try-banner-h`), so it covers nothing.
 */
export function TryBannerHost({ banner }: { readonly banner: { readonly text: string } }) {
  useEffect(() => {
    document.documentElement.style.setProperty('--try-banner-h', '1.5rem');
    return () => {
      document.documentElement.style.removeProperty('--try-banner-h');
    };
  }, []);
  return (
    <section className="fy-try-banner" aria-label="This is a test instance">
      {banner.text}
    </section>
  );
}

/** Draws the banner when the rule says so: this app is a try build, or the selected daemon says it is one. */
export function TryBannerGate() {
  const { runtime } = useShell();
  useSyncExternalStore(runtime.subscribe, runtime.version, runtime.version);
  const selected = runtime.daemons.snapshot().selected;
  const banner = thisBuildTryBanner(selected === null ? undefined : runtime.tryInstanceOf(selected));
  return banner === undefined ? null : <TryBannerHost banner={banner} />;
}
