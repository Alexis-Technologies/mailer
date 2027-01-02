// Not ported: what the live runs share: a fetch that keeps the JSON a provider
// answered with, as a receipt holds its id alone and a test asks what became of
// the message, the media the runs upload, and the wait for a person.
const fs = require('node:fs');
const path = require('node:path');

const FIXTURES = path.join(__dirname, '..', '..', 'fixtures', 'e2e');

const captureAnswers = () => {
  const answers = [];
  const capture = async (url, init) => {
    const response = await fetch(url, init);
    const text = await response.clone().text();
    try {
      answers.push(JSON.parse(text));
    } catch {
      answers.push(text);
    }
    return response;
  };
  return { fetch: capture, answers };
};

// Small media of the repository, drawn for it: a square that moves, a tone.
const mediumOf = (filename, contentType) => ({
  content: fs.readFileSync(path.join(FIXTURES, filename)),
  contentType,
  filename,
});

const FIND_MILLISECONDS = 300_000;
const LOOK_MILLISECONDS = 2000;

// Looks until a person has done what the run waits for, and gives what it found.
const waitFor = async (look, complaint, milliseconds = FIND_MILLISECONDS) => {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    const found = await look();
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, LOOK_MILLISECONDS));
  }
  throw new Error(complaint);
};

const PICTURE_URL = 'https://mailerat.vercel.app/logo.png';

module.exports = {
  PICTURE_URL,
  captureAnswers,
  waitFor,
  picture: () => mediumOf('picture.png', 'image/png'),
  animation: () => mediumOf('animation.gif', 'image/gif'),
  audio: () => mediumOf('audio.m4a', 'audio/mp4'),
  video: () => mediumOf('video.mp4', 'video/mp4'),
};
