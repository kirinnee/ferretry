# Offline account health snapshots

Snapshot date: 2026-12-21. No runtime downloads.

- Common passwords: first 1,000 lines, in source order, of [SecLists 10k-most-common.txt](https://raw.githubusercontent.com/danielmiessler/SecLists/3b393777c83b410f997f1d8033b66a96716566e9/Passwords/Common-Credentials/10k-most-common.txt); revision 3b393777c83b410f997f1d8033b66a96716566e9. MIT, Daniel Miessler; full notice in SecLists-LICENSE.txt. Used only inside the holder for a strength bucket.
- TOTP sites: domain fields from the selected entries in [2fa.directory](https://github.com/2factorauth/twofactorauth/tree/04cbdd2a85a47086890b6f939be5d3042ca4a822/entries), included only when their tfa array contains totp: github.com, gitlab.com, mail.google.com, azure.microsoft.com, amazon.com, dropbox.com, discord.com, slack.com, bitbucket.org, npmjs.com. Revision 04cbdd2a85a47086890b6f939be5d3042ca4a822. MIT, 2factorauth and Contributors; full notice in 2fa-directory-LICENSE.md. This deliberately small snapshot is incomplete; an absent host says nothing about support. Exact listed hosts and their subdomains match; lookalike suffixes never do.

Refresh by repeating the same extraction from a reviewed upstream revision, retaining these licences and recording the new revision and date.
