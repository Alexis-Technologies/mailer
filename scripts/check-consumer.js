// Not ported: the consumer type test of node-modules-packages, run with
// `pnpm run check:consumer`: every entry of the exports map imported by the
// name of the package under `module: nodenext`, from ESM (esm.mts) and from
// CommonJS (cjs.cts), so a `types` condition that points at no file, or an
// entry whose declarations do not resolve as a consumer resolves them, fails
// where tsd and check:dts, which compile the .d.ts by path, pass.  The two
// files are written from the exports map on each run.

const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const pkg = require('../package.json');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'tests/consumer');

const specifiersOf = (exportsMap) => {
  const specifiers = [];
  for (const key of Object.keys(exportsMap)) {
    specifiers.push(key === '.' ? pkg.name : `${pkg.name}/${key.slice(2)}`);
  }
  return specifiers;
};

const sourcesOf = (specifiers) => {
  let esm = '// Written by scripts/check-consumer.js from the exports map.\n';
  let cjs = esm;
  let names = '';
  for (let index = 0; index < specifiers.length; index++) {
    esm += `import * as entry${index} from '${specifiers[index]}';\n`;
    cjs += `import entry${index} = require('${specifiers[index]}');\n`;
    names += index === 0 ? `entry${index}` : `, entry${index}`;
  }
  esm += `\nexport const entries = [${names}];\n`;
  cjs += `\nexport = [${names}];\n`;
  return { esm, cjs };
};

const main = () => {
  const { esm, cjs } = sourcesOf(specifiersOf(pkg.exports));
  fs.writeFileSync(path.join(DIR, 'esm.mts'), esm);
  fs.writeFileSync(path.join(DIR, 'cjs.cts'), cjs);
  const tsc = path.join(ROOT, 'node_modules/typescript/bin/tsc');
  const result = spawnSync(process.execPath, [tsc, '-p', DIR], { cwd: ROOT, stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
};

if (require.main === module) main();

module.exports = { sourcesOf, specifiersOf };
