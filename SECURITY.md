# Security policy for Owlbear Bard

Please report vulnerabilities privately to the maintainers of [AgrinGIT/Owlbear-Bard](https://github.com/AgrinGIT/Owlbear-Bard/security) through GitHub's private reporting feature if available. If it is unavailable, request a private contact in an issue without disclosing sensitive details. Include the affected revision, reproduction steps and impact in the private report. Redact room identifiers, URLs with tokens and personal data.

## Data boundaries

- Scene definitions are stored in the browser. Exported backups contain URLs and local media references. Treat them as sensitive.
- Active scene data, including URLs, is sent to the room even in **Only me** mode. This mode controls playback. It offers no confidentiality.
- Each listener loads media directly from the source. Use trusted HTTPS hosts. The current schema accepts HTTP(S) URLs without embedded usernames or passwords.
- Message validation checks structure and size. It does not authenticate the sender as GM. Do not authorize storage access based on client role or channel name.
- The music API requires the local emulator. One instance serves one library. The owner code allows changes. The listener code allows reading any known file in this library. Scope is independent of room membership. Use separate browser profiles and only trusted local test data.
- Stop the server to invalidate access codes and sessions. Never publish the emulator, the access file, .wrangler data or codes. Keep secrets out of client code, Vite variables, backups and logs.
