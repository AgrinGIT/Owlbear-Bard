# Security policy for Owlbear Bard

Please report vulnerabilities privately to the maintainers of [AgrinGIT/Owlbear-Bard](https://github.com/AgrinGIT/Owlbear-Bard/security) through GitHub's private reporting feature if available. If it is unavailable, request a private contact in an issue without disclosing sensitive details. Include the affected revision, reproduction steps and impact in the private report. Redact room identifiers, URLs with tokens and personal data.

## Data boundaries

- Scene definitions are stored in the browser. Exported backups contain URLs and local media references. Treat them as sensitive.
- The coordinator checks SDK connection identifiers and current role for room commands. The private scene mix stays local. Public playback still reveals playable URLs to the audience. Never use private credentials in URLs, titles or filenames.
- The loopback emulator grants its listener code access to any known file. Restarting invalidates those temporary codes. Do not expose the emulator, its access file or its storage.
- Cloud file access is independent of room roles. Use a private R2 bucket with exactly one installation. Default to separate invitations scoped to selected objects. Only trust a listener with library-wide access if they may read all future uploads too. Server-side session and grant expiry apply even if the browser retains a cookie. Revoke it when they leave. A listener can retain received bytes. Possession of an unused invitation grants access.
- Keep owner codes, digests, cookies, invitations and API tokens out of source control, exported libraries, logs, support reports and Vite variables. Rotate a compromised credential promptly. Follow the [owner guide](docs/cloud.md) for revocation and recovery.
- Use separate browser profiles for separate owners. Signing out of cloud audio does not clear personal browser libraries or local exports. Do not share unencrypted backups.
