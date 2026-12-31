# Changelog

## 0.1.0-rc.1

- The package now carries its TypeScript types. Without them the project an
  install creates did not compile (`TS7016`), from the Firebase CLI and from
  Fuego alike. The functions and the settings are the same.

## 0.1.0-rc.0

- First version: `requestExport` (callable, the caller's own data, one export
  at a time and `MIN_INTERVAL_HOURS` between two), `onExportRequested` (admin
  requests in `EXPORTS_COLLECTION`), `runExport` (Firestore documents,
  collections and `collection:field` queries, Realtime Database paths, Storage
  files and folders, the Authentication record; one streamed zip or a folder;
  a manifest) and `deleteExpiredExports` (`RETENTION_DAYS`, only under
  `OUTPUT_PREFIX`). Path settings written like Delete User Data's.
