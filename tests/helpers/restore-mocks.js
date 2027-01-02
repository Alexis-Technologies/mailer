// Not ported: restores what a test mocked once it ends, for a file whose tests
// mock a method or the timers. Node restores `t.mock` after each test itself;
// Deno 2.9.6 gives every test one mock (`t.mock` is the `mock` of node:test)
// and runs no `t.after()` of a test inside a `describe`, so a method or a
// timer one test mocked stayed mocked for the next, and enabling the timers
// again threw. It does run `afterEach`, at the top of a file too.
const { afterEach, mock } = require('node:test');

const restoreMocksAfterEach = () =>
  afterEach(() => {
    mock.restoreAll();
    mock.timers.reset();
  });

module.exports = { restoreMocksAfterEach };
