/**
 * "Connected to <machine>": the toast that replaced the bare Connected page (onboarding O4). A device view, mounted once at
 * the frame root, so it shows on whatever page the pairing lands on and goes by itself after a few seconds.
 */
import { Check, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import { dismissPairedToast, PAIRED_TOAST_MS, takePairedToast } from '../../lib/paired-toast.ts';

export function PairedToast() {
  const [machine, setMachine] = useState<string | undefined>(() => takePairedToast());
  useEffect(() => {
    if (machine === undefined) return undefined;
    const timer = setTimeout(() => {
      dismissPairedToast();
      setMachine(undefined);
    }, PAIRED_TOAST_MS);
    return () => clearTimeout(timer);
  }, [machine]);
  if (machine === undefined) return null;
  return (
    <div className="fy-pair-toast" role="status" data-paired-toast="">
      <Check size={18} aria-hidden="true" />
      <span className="fy-pair-toast__text">
        Connected to <strong>{machine}</strong>
      </span>
      <button
        type="button"
        className="fy-pair-toast__close"
        aria-label="Dismiss"
        onClick={() => {
          dismissPairedToast();
          setMachine(undefined);
        }}
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
