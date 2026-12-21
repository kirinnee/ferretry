/**
 * ONE CALL AT A TIME: Talk on another ferret while a call is on asks first. The button that ends it and starts here is a
 * tap of its own, so the new call's sound output is still made inside a gesture.
 */
import { displayCallsign } from '@ferretry/core-ferrets/contract';
import { BottomSheet, Button } from '../../shell-voice.ts';
import './call.css';

export interface EndCallAskProps {
  /** The ferret on the call that is on, while the question is open. */
  readonly other: string | null;
  readonly onCancel: () => void;
  readonly onConfirm: (other: string) => void;
}

export function EndCallAsk({ other, onCancel, onConfirm }: EndCallAskProps) {
  if (other === null) return null;
  const name = displayCallsign(other);
  return (
    <BottomSheet ariaLabel="End the current call?" closeLabel="Cancel" id="fy-voice-end-call" onClose={onCancel} open>
      <div className="fy-call-ask" data-call-ask={other}>
        <p>You are on a call with {name}. End it and start one here?</p>
        <Button data-call-ask-confirm="" onClick={() => onConfirm(other)} type="button" variant="primary">
          End call and start here
        </Button>
        <Button data-call-ask-cancel="" onClick={onCancel} type="button" variant="ghost">
          Cancel
        </Button>
      </div>
    </BottomSheet>
  );
}
