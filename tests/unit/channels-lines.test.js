// Not ported: tests of the lines of a text of Markdown, kept by ./teams and
// ./google-chat.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { keepLines } = require('../../src/internal/channel/lines.js');

describe('keepLines()', () => {
  it('should end a line that Markdown joins to the next with a hard break', () => {
    const cases = [
      ['one', 'one'],
      ['', ''],
      ['\n', '\n'],
      ['one\ntwo', 'one  \ntwo'],
      ['one\r\ntwo\r\n\r\nthree', 'one  \ntwo\n\nthree'],
      ['one\ntwo\n\nthree\n', 'one  \ntwo\n\nthree\n'],
      ['- item\n- item two', '- item  \n- item two'],
      ['one\\\ntwo', 'one\\\ntwo'],
      ['one\n \ntwo', 'one  \n \ntwo'],
    ];
    for (const [text, expected] of cases) {
      assert.strictEqual(keepLines(text), expected, JSON.stringify(text));
    }
  });

  it('should leave the lines of a block of code as they are', () => {
    const code = '```js\nconst a = 1;\nconst b = 2;\n```\n';
    assert.strictEqual(keepLines(`one\n${code}two\nthree`), `one  \n${code}two  \nthree`);
    assert.strictEqual(keepLines('~~~\na\nb'), '~~~\na\nb');
  });

  it('should take a long text in linear time', () => {
    const text = 'line\n'.repeat(200_000);
    assert.strictEqual(keepLines(text).length, text.length + 2 * 199_999);
  });
});
