# src/smtp/CLAUDE.md — The SMTP client

The rules that span the transports are in [src/CLAUDE.md](../CLAUDE.md).

- The client keeps upstream's plain `TypeError` for a connection that closed, a timeout
  and a reply out of turn (`smtp-connection.js`, `data-stream.js`): they are failures of a
  send, which become its receipt, not input refused.
- **Not to repeat** (read in the code of other libraries in October 2026, not reproduced except for
  emailjs, which was run against fake SMTP servers): no dot-stuffing (emailjs); STARTTLS that
  accepts any certificate, or falls back to plain text and sends AUTH (emailjs, worker-mailer,
  unemail without `requireTLS`); retrying permanent SMTP 5xx (sently).
