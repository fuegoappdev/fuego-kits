# Changelog

## 0.1.0 (unreleased)

- First version: `onBudgetAlert` unlinks the project's billing account when a
  budget notification reaches `budget × THRESHOLD`, in simulate mode by
  default. Ported from Fuego's devtools-demo stop-billing function (Google's
  sample "Disable billing usage with notifications"); unlike the sample, a
  billing state that cannot be read never unlinks.
