# Changelog

## 0.1.0-rc.0

- First version: `deliverWrites` delivers queued `set`, `merge`, `update`,
  `create` and `delete` writes once their `deliverTime` has passed, with a lease
  per queue document and one transaction per delivery.
