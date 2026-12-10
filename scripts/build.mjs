// Builds dist/chrome and dist/firefox from src/ plus the merged manifests.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => JSON.parse(readFileSync(join(root, f), 'utf8'));

// Objects merge recursively; arrays merge element-wise.
function merge(base, over) {
  if (Array.isArray(base) && Array.isArray(over)) {
    return base.map((v, i) => (i < over.length ? merge(v, over[i]) : v));
  }
  if (base && over && typeof base === 'object' && typeof over === 'object') {
    const out = { ...base };
    for (const [k, v] of Object.entries(over)) out[k] = k in base ? merge(base[k], v) : v;
    return out;
  }
  return over;
}

const base = read('manifest.base.json');
for (const target of ['chrome', 'firefox']) {
  const out = join(root, 'dist', target);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  cpSync(join(root, 'src'), out, { recursive: true });
  const manifest = merge(base, read(`manifest.${target}.json`));
  writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`built dist/${target}`);
}
