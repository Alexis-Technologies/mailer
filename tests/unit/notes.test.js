// The notes of the repository are split by folder: a CLAUDE.md holds the rules of the code beside
// it, the root one what applies everywhere and a table of the rest. This keeps the split true: every
// file is in the table, every path and link they give exists, and none grows back past its length.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');

const ROOT = path.join(__dirname, '../..');
const SKIPPED = new Set(['node_modules', 'coverage', 'dist']);
const MAX_LINES = new Map([
  ['CLAUDE.md', 280],
  ['src/CLAUDE.md', 380],
]);
const MAX_LINES_OF_A_FOLDER = 250;

const findNotes = (directory = '') => {
  const found = [];
  for (const entry of fs.readdirSync(path.join(ROOT, directory), { withFileTypes: true })) {
    const relative = path.posix.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!entry.name.startsWith('.') && !SKIPPED.has(entry.name)) {
        found.push(...findNotes(relative));
      }
    } else if (entry.name === 'CLAUDE.md') found.push(relative);
  }
  return found;
};

const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const notes = findNotes().toSorted();

describe('Notes', () => {
  it('should have every CLAUDE.md of a folder in the table of the root one, and no other', () => {
    const listed = [];
    for (const match of read('CLAUDE.md').matchAll(/^\| \[([^\]]+)\]\(([^)]+)\) \|/gm)) {
      assert.strictEqual(match[1], match[2]);
      listed.push(match[1]);
    }
    assert.deepStrictEqual(
      listed.toSorted(),
      notes.filter((file) => file !== 'CLAUDE.md'),
    );
  });

  it('should keep each within the length an agent reads at once', () => {
    for (const file of notes) {
      const lines = read(file).split('\n').length;
      const limit = MAX_LINES.get(file) ?? MAX_LINES_OF_A_FOLDER;
      assert.ok(lines <= limit, `${file} has ${lines} lines, more than ${limit}`);
    }
  });

  it('should name only the paths and links that exist', () => {
    const missing = [];
    for (const file of [...notes, 'ROADMAP.md']) {
      const text = read(file);
      for (const [, target] of text.matchAll(/\]\((?!https?:)([^)#]+)[^)]*\)/g)) {
        const resolved = path.join(ROOT, path.dirname(file), target);
        if (!fs.existsSync(resolved)) missing.push(`${file}: (${target})`);
      }
      const named = /`((?:src|tests|scripts|docs|bench)\/[\w./-]+\.(?:js|ts|json|md|mts|yml))`/g;
      for (const [, target] of text.matchAll(named)) {
        if (!fs.existsSync(path.join(ROOT, target))) missing.push(`${file}: ${target}`);
      }
    }
    assert.deepStrictEqual(missing, []);
  });

  it('should list every private module of src/internal/ in its notes', () => {
    for (const directory of ['src/internal', 'src/internal/channel']) {
      const layout = read(`${directory}/CLAUDE.md`).split('```')[1];
      const listed = [
        ...new Set(
          layout
            .match(/^ *[\w-]+\.js(?: {2}[\w-]+\.js)*/gm)
            .join(' ')
            .match(/[\w-]+\.js/g),
        ),
      ];
      const modules = fs.readdirSync(path.join(ROOT, directory)).filter((n) => n.endsWith('.js'));
      assert.deepStrictEqual(listed.toSorted(), modules.toSorted());
    }
  });
});
