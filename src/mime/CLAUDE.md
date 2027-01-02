# src/mime/CLAUDE.md — The MIME builder and DKIM

The rules that span the transports are in [src/CLAUDE.md](../CLAUDE.md).

- **Not to repeat** (read in the code of other libraries in October 2026, not reproduced): Bcc in
  the headers of the message (worker-mailer); relaxed body canonicalization of DKIM that drops every
  empty line instead of the trailing ones (sently); inline images in `multipart/mixed` instead of
  `multipart/related` (Upyo, unemail); no CRLF sanitization and `os.EOL` instead of CRLF (MIMEText).
  The Upyo one came with the port and is in `BUGS.md`, "Code ported from upyo".
