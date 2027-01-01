# Changelog

## 0.1.0-rc.1

- The package now carries its TypeScript types. Without them the project an
  install creates did not compile (`TS7016`), from the Firebase CLI and from
  Fuego alike. The functions and the settings are the same.

## 0.1.0-rc.0

- First version: `onBudgetAlert` unlinks the project's billing account when a
  budget notification reaches `budget × THRESHOLD`, in simulate mode by
  default. Ported from Fuego's devtools-demo stop-billing function (Google's
  sample "Disable billing usage with notifications"); unlike the sample, a
  billing state that cannot be read never unlinks.
