# src/mongodb/CLAUDE.md — The outbox, the audit sink and the idempotency store

The collections of the application's `MongoClient` are passed in, its driver never required. The
outbox is a `QueueSource` ([queue/CLAUDE.md](../queue/CLAUDE.md)), the sink an `AuditSink`
([audit/CLAUDE.md](../audit/CLAUDE.md)). The ranks of the states it stores never change.

- The structural types of drivers passed in (`MongoCollectionLike` of `src/mongodb/index.d.ts`,
  the child process of `./sendmail`) take `any` where the driver's own types are generic, so
  that the classes of the real drivers fit them.
