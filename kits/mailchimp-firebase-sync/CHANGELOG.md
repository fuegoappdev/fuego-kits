# Changelog

## 0.5.4-rc.1

- The package now carries its TypeScript types. Without them the project an
  install creates did not compile (`TS7016`), from the Firebase CLI and from
  Fuego alike. The functions and the settings are the same.

## 0.5.4-rc.0

- First version: a port of Mailchimp's Firebase Extension
  `mailchimp/mailchimp-firebase-sync` 0.5.4, with the same five functions,
  settings and data contract, on 2nd gen Cloud Functions and Node.js 22. The
  version starts at the extension's, so the move from the extension reads as a
  continuation.
