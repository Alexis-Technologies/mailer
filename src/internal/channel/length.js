// Not ported: the length of a text in characters, as WhatsApp, Messenger,
// Telegram and Discord count it: an emoji is one, though two units of UTF-16.

const charactersOf = (text) => {
  let characters = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.codePointAt(i) > 0xffff) i++;
    characters++;
  }
  return characters;
};

module.exports = { charactersOf };
