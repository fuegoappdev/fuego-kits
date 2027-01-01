# Changelog

## 0.1.0-rc.1

- The package now carries its TypeScript types. Without them the project an
  install creates did not compile (`TS7016`), from the Firebase CLI and from
  Fuego alike. The functions and the settings are the same.

## 0.1.0-rc.0

- First version: `deliverWrites` delivers queued `set`, `merge`, `update`,
  `create` and `delete` writes once their `deliverTime` has passed, with a lease
  per queue document and one transaction per delivery.
