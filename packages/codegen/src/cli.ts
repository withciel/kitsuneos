import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCodegen } from './index.js';

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(here, '..');
const defaultFixture = resolve(packageRoot, 'fixtures/demo-schema.json');
const defaultOutput = resolve(packageRoot, '../client/src/generated.ts');

const argValue = (flag: string): string | undefined => {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const schemaArg = argValue('--schema');
const outArg = argValue('--out');
const fixturePath = schemaArg ? resolve(schemaArg) : defaultFixture;
const outputPath = outArg ? resolve(outArg) : defaultOutput;

const check = process.argv.includes('--check');
const result = runCodegen({
  fixturePath,
  outputPath,
  check,
  readFile: (path) => readFileSync(path, 'utf8'),
  writeFile: (path, contents) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  },
});

if (check && result.changed) {
  console.error('Generated client is out of date. Run `pnpm codegen`.');
  process.exit(1);
}

if (!check) {
  console.log(`Wrote ${outputPath}`);
}
