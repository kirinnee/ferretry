# Saved registry copies

This browser saves a publisher's verified signed list after a successful read and
the current versions of items the person opens. It does not download every item.
When the publisher cannot be reached, Subscriptions and Add skills show the saved
list, its publication and saved dates, size, and the last successful answer's age.
An item without a saved body says **Needs kirin-box** (using that publisher's name).

The browser checks the publisher fingerprint and signed list on every stored
read, and checks each item's digest before showing or installing it. Installation
carries the signed manifest and item through the existing install-from-file path;
the person's own daemon checks them again. A changed or incomplete copy is
removed with a sentence. An older live list cannot replace a newer saved revision.

The small index and separate item bodies share one IndexedDB transaction, with a
version comparison that prevents two tabs from mixing lists. Limits are 50 MiB
overall and 20 MiB per registry; the oldest item that is not open is evicted first.
Oversized items are not saved. Unavailable or full browser storage is reported,
and live browsing continues.

Only a refusal received inside the publisher's verified session means membership
is gone. A carrier failure, relay refusal or timeout cannot delete copies. A
reachable publisher that requires an unlock shows the unlock prompt. Leaving,
Forget, lost membership, a removed registry grant and **Remove saved copy** delete
the corresponding saved data. Remove also clears the revision history so a
publisher restored from a backup can be read again; installed items stay.

Anyone who can open Ferretry on this phone can read its saved copies. They are not
encrypted by this feature.

## Declared gaps

- Older versions opened through the update sheet are not saved. Offline, their
  controls say **Needs kirin-box**; the current saved version remains usable.
- No fetch runs while the app is closed. There is no background synchronization.
- Find and new withdrawn-item banners are separate pieces.
