# Changelog

## 0.1.0-rc.1

- The package now carries its TypeScript types. Without them the project an
  install creates did not compile (`TS7016`), from the Firebase CLI and from
  Fuego alike. The functions and the settings are the same.

## 0.1.0-rc.0

- First version: `onDeleted` deletes the Cloud Storage files a deleted
  document referenced and its folder, `onUpdated` (with `ON_UPDATE`) the files
  an update stopped referencing, `deletePrefixPage` the rest of a large folder.
  Simulate by default.
