// Not ported: the lines of a text read as Markdown, where a line end alone is
// a space: an alert of several lines would come as one. Each is kept by the
// two spaces of a hard line break, which ./teams and ./google-chat share.

const FENCE = /^ {0,3}(?:```|~~~)/;

// A text whose lines Markdown keeps. A blank line ends a paragraph already,
// and the lines of a block of code are its own.
const keepLines = (text) => {
  let result = '';
  let from = 0;
  let isCode = false;
  for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', from)) {
    const line = text.slice(from, text[end - 1] === '\r' && end > from ? end - 1 : end);
    const isFence = FENCE.test(line);
    if (isFence) isCode = !isCode;
    const next = text[end + 1];
    const isJoined =
      !isCode &&
      !isFence &&
      line.trim() !== '' &&
      !line.endsWith('\\') &&
      next !== undefined &&
      next !== '\n' &&
      next !== '\r';
    result += isJoined ? `${line}  \n` : `${line}\n`;
    from = end + 1;
  }
  return from === 0 ? text : result + text.slice(from);
};

module.exports = { keepLines };
