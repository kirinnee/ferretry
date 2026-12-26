/**
 * THE "FINISH SETTING UP" LINE (B5-19 S11): a project that was made without the wizard (a ferret started in a repo, a
 * confirmed discovery) has not been through its steps. The project page says so in ONE line (36 px, 44 on a phone) with one
 * plain outline button, never filled (Start is the page's one filled button); Settings stands in the three dots. Drawn only once
 * the settings file says the setup is not finished: a file not read yet, or not readable, says nothing.
 */
import { Button, useLayoutMode } from '@ferretry/app/ui';
import { bannerLine, bannerLinePhone } from './settings-model.ts';

export interface SetupBannerProps {
  readonly name: string;
  readonly onOpenSteps: () => void;
}

export function SetupBanner({ name, onOpenSteps }: SetupBannerProps) {
  const phone = useLayoutMode() === 'drawer';
  return (
    <div
      className="grid min-h-[36px] min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-sm rounded-panel border border-border-strong bg-surface-2 py-0 pl-sm pr-xs max-md:min-h-[44px]"
      role="status"
      data-setup-banner=""
    >
      <p className="m-0 min-w-0 truncate text-ui font-medium text-fg">{phone ? bannerLinePhone : bannerLine(name)}</p>
      <Button
        variant="outline"
        className="min-h-[28px] shrink-0 max-md:min-h-[36px]"
        onClick={onOpenSteps}
        data-setup-steps=""
      >
        {phone ? 'Finish' : 'Open the steps'}
      </Button>
    </div>
  );
}
