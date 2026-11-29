// Ported from upyo v0.7.0 (packages/jmap/src/session.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

// Finds the first account with mail capability from a JMAP session.
const findMailAccount = (session) => {
  const { accounts } = session;
  const accountIds = Object.keys(accounts);
  for (let i = 0; i < accountIds.length; i++) {
    const accountId = accountIds[i];
    if ('urn:ietf:params:jmap:mail' in accounts[accountId].accountCapabilities) {
      return accountId;
    }
  }
  return null;
};

module.exports = { findMailAccount };
