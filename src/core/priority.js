// Ported from upyo v0.7.0 (packages/core/src/priority.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

// Compares two priority levels and returns a number indicating their
// relative order.
const comparePriority = (a, b) => {
  if (a === b) return 0;
  if (a === 'high') return -1;
  if (b === 'high') return 1;
  return a === 'low' ? 1 : -1;
};

module.exports = { comparePriority };
