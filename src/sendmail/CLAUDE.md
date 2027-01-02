# src/sendmail/CLAUDE.md — The sendmail transport

The rules that span the transports are in [src/CLAUDE.md](../CLAUDE.md).

- `./sendmail` reads `process.env.PATH` to find its command for `verify()`, as `spawn` finds it for
  a send, so that the check and the child look in the same places; the child gets the environment of
  the process (on Deno, `--allow-run` and `--allow-env`).
