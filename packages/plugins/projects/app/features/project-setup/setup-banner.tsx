/**
 * THE "FINISH SETTING UP" BANNER (B5-19 S11): a project that was made without the wizard (a ferret started in a repo, a
 * confirmed discovery) has not been through its steps. The project page says so in one line, with the two ways on: the steps,
 * or the settings screen for a person who would rather edit than be walked. Drawn only once the settings file says the
 * setup is not finished: a file not read yet, or not readable, says nothing.
 */
import { Button } from '@ferretry/app/ui';
import { bannerLine } from './settings-model.ts';

export interface SetupBannerProps {
  readonly name: string;
  readonly onOpenSteps: () => void;
  readonly onOpenSettings: () => void;
}

export function SetupBanner({ name, onOpenSteps, onOpenSettings }: SetupBannerProps) {
  return (
    <div
      className="flex flex-wrap items-center gap-sm rounded-panel border border-border-strong bg-surface-2 px-panel py-2"
      role="status"
      data-setup-banner=""
    >
      <p className="m-0 min-w-0 flex-1 basis-64 text-ui font-medium text-fg">{bannerLine(name)}</p>
      <div className="flex flex-wrap gap-sm">
        <Button variant="primary" className="min-h-control" onClick={onOpenSteps} data-setup-steps="">
          Open the steps
        </Button>
        <Button variant="outline" className="min-h-control" onClick={onOpenSettings} data-setup-settings="">
          Open settings
        </Button>
      </div>
    </div>
  );
}
