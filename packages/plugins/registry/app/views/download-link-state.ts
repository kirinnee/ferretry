/** One tab binding shared by the landing screen and pairing-return view. */
import { DownloadLinkTab } from '../lib/download-link-tab.ts';

let browserTab: DownloadLinkTab | undefined;
export function browserDownloadTab(): DownloadLinkTab {
  if (browserTab !== undefined) return browserTab;
  const after = (delay: number, run: () => void) => {
    const timer = setTimeout(run, delay);
    return () => clearTimeout(timer);
  };
  try {
    browserTab = new DownloadLinkTab(globalThis.sessionStorage, Date.now, after);
  } catch {
    browserTab = new DownloadLinkTab(undefined, Date.now, after);
  }
  return browserTab;
}
