# Changelog

## Owlbear Bard — Unreleased

- Added opt-in library-wide listener access, live permission changes, owner-approved session extensions and immediate revocation for subsequent audio requests.

- Prepared a separate private R2 Worker with SQLite-backed quota reservations, scoped invitations, durable sessions and request limits.
- Added bilingual access management, storage warnings, restricted v1 export fields and a resumable transfer from the local catalog.
- Added local cloud integration checks, a dry-run build and a manual update workflow for an existing deployment.

- Added a compact bilingual mixer, independent live layer controls and quick effect pads.
- Added private saved links, folders, search, filtering, v1 backups and a manually opened visible YouTube viewer.
- Reduced SDK traffic with local panel snapshots, grouped clock replies, request backoff and slider coalescing.
- Switched local installation instructions and the R2 check to localhost.

- Added SDK-based GM selection, sender checks, private scene snapshots and duplicate command filtering.
- Added clock sampling, late-join and reconnect recovery, bounded drift correction and localized playback diagnostics.
- Disabled the hidden YouTube player and removed its CSP permissions while preserving imported scene data.
- Added simulated two-client playback tests and a manual Owlbear Rodeo room checklist.
- Kept the listener panel usable when browser storage is blocked and added recovery for temporary SDK failures.
- Added Russian and English panels, automatic initial language selection and a local language preference.
- Added search, sorting, duration, bulk file management, GM-only audition and room playback from the library.
- Added reusable v1 playlists and one-shot effects alongside scenes. Older backups open with empty new sections.
- Added background sequencing, shuffle, repeat modes, fades, playback position, seek and synchronized per-track controls.
- Added regression coverage for migration, UI text, queue messages, playback and preserved R2 upload timestamps.

- Added a local Miniflare R2 music library with batch uploads, drag and drop, progress, folders and scene reuse.
- Added owner and listener access, upload checks, quotas, deduplication and HTTP byte ranges.
- Added source detection and a message for unsupported Suno links.

- Separated the package, Worker, broadcast channels and browser storage from Ambient Forge.
- Kept version 1 library imports, including .aforge and Djinni conversion, and switched new backups to .obard.
- Removed upstream analytics and account settings. Isolated preview edits from saved data.
- Updated Vite to 6.4.6 and added regression tests for playback, storage and imports.

## Ambient Forge history (Marevo)

## 0.1.10 - 2026-10-12

- Avoided redundant Play/Pause commands to unaffected audio and YouTube tracks during scene changes.
- Cleared an old fade-out when the same scene is restarted quickly, preventing overlapping copies.
- Added playback regression tests for fade-out, rapid restart, and 0% YouTube volume.

## 0.1.9 - 2026-09-01

- Made local master volume and mute updates smooth and reliable, including a true mute at 0%.
- Prevented stale master-volume messages from overriding newer changes.
- Preserved list position and control focus after Play, Stop, and volume changes.
- Improved fade-out completion to avoid abrupt source teardown and orphan runtimes.
- Added regression coverage for master-volume synchronization and validation.

## 0.1.8 - 2026-08-31

- Applied supported cloud-link normalization immediately after pasting or editing a URL.
- Normalized links when opening existing scenes while keeping saved scenes compatible.

## 0.1.7 - 2026-08-31

- Added automatic conversion of public Dropbox share links to raw media URLs.
- Applied URL normalization both when saving scenes and when starting playback.
- Added tests for Dropbox link conversion and playback compatibility.

