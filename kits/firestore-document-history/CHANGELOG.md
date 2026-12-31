# Changelog

## 0.1.0-rc.1

- The package now carries its TypeScript types. Without them the project an
  install creates did not compile (`TS7016`), from the Firebase CLI and from
  Fuego alike. The functions and the settings are the same.

## 0.1.0-rc.0

- First version: one history entry per write, in a subcollection or a top-level collection, with the writer's identity, three storage modes, ignored fields, retention through `expireAt` and a 1 MiB guard.
