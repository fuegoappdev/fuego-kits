# Changelog

## 0.1.0-rc.0

- First version: `onDeleted` deletes the Cloud Storage files a deleted
  document referenced and its folder, `onUpdated` (with `ON_UPDATE`) the files
  an update stopped referencing, `deletePrefixPage` the rest of a large folder.
  Simulate by default.
