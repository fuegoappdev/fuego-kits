# Changelog

## 0.3.12-rc.0

- First version: a port of the Firebase Extension `firestore-stripe-payments`
  (Run Payments with Stripe) 0.3.12, with the same six functions, settings and
  data contract, on 2nd gen Cloud Functions and Node.js 22. The version starts
  at the extension's, so the move from the extension reads as a continuation.
  The changes from the extension are listed in README.md.
- A `./lib` export with the checkout field checks and the document types,
  which load without the Admin SDK, the Stripe client or the kit's params.
