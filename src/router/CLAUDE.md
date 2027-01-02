# src/router/CLAUDE.md — The router of the channels

The rules that span the transports are in [src/CLAUDE.md](../CLAUDE.md).

- **A channel without a route fails as `unsupported`.** notifme-sdk, whose channel with no provider
  logs the whole request, recipient included, and reports success, is what not to repeat (read in
  its code in October 2026, not reproduced).
