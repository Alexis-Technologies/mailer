# src/bullmq/CLAUDE.md — The BullMQ driver

`Queue` and `Worker` of BullMQ are passed in, never required. The contract of a driver and the jobs
are in [queue/CLAUDE.md](../queue/CLAUDE.md).

- **Per-tenant fairness (groups) is a feature of BullMQ Pro only;** the type definitions of BullMQ 6
  have no group options. Tenants in turn are of the sources (`./mongodb`, the memory queue).
