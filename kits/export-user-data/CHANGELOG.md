# Changelog

## Unreleased

- First version: `requestExport` (callable, the caller's own data, one export
  at a time and `MIN_INTERVAL_HOURS` between two), `onExportRequested` (admin
  requests in `EXPORTS_COLLECTION`), `runExport` (Firestore documents,
  collections and `collection:field` queries, Realtime Database paths, Storage
  files and folders, the Authentication record; one streamed zip or a folder;
  a manifest) and `deleteExpiredExports` (`RETENTION_DAYS`, only under
  `OUTPUT_PREFIX`). Path settings written like Delete User Data's.
