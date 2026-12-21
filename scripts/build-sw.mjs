// Writes public/sw.js from src/sw.js with the list of files to keep offline and a
// version derived from their contents, so a new deploy replaces the old offline copy.
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';

const root = 'public';
const walk = d => readdirSync(d).flatMap(f => {
  const p = join(d, f);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const files = walk(root)
  .filter(p => !p.endsWith('sw.js') && !p.endsWith('connect.html') && !relative(root, p).startsWith('.'))
  .sort();
const hash = createHash('sha256');
for (const f of [...files, 'src/sw.js']) hash.update(f).update(readFileSync(f));
const version = hash.digest('hex').slice(0, 12);
const shell = ['/', ...files.filter(f => !f.endsWith('index.html')).map(f => '/' + relative(root, f))];

const out = readFileSync('src/sw.js', 'utf8')
  .replaceAll('__BUILD__', version)
  .replace('__SHELL__', JSON.stringify(shell));
writeFileSync(join(root, 'sw.js'), out);
console.log(`sw.js ${version}: ${shell.length} files kept offline`);
