// Build the static demo separately from the loopback-only Claude Code adapter.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  renameSync,
  mkdtempSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const read = (file) => readFileSync(file, 'utf8');
for (const line of read('site/kicad/engine.sha256').trim().split('\n')) {
  const [hash, name] = line.split(/\s+/);
  assert.equal(
    createHash('sha256')
      .update(readFileSync('site/kicad/' + name))
      .digest('hex'),
    hash,
    name,
  );
}
for (const [revision, suffix] of [
  ['', ''],
  ['-revB', '-B'],
]) {
  const drawing = readFileSync('boards/Bench-01' + revision + '/Bench-01.kicad_sch');
  assert(
    drawing.equals(readFileSync('site/model/Bench-01' + suffix + '.kicad_sch')),
    'Update the bundled schematic.',
  );
  const board = readFileSync('boards/Bench-01' + revision + '/Bench-01.kicad_pcb');
  const sample = 'site/model/Bench-01' + suffix + '.kicad_pcb';
  assert(
    board.equals(readFileSync(sample)),
    'Update ' + sample + ' from the KiCad project before building.',
  );
}
mkdirSync('.local', { recursive: true });
const temp = mkdtempSync('.local/build-');
const demo = process.argv.includes('--demo');
const includeFonts =
  !demo && existsSync('.local/hosted-fonts/faces.css') && !process.argv.includes('--fallback');
try {
  cpSync('site', temp, { recursive: true, filter: (path) => !/(^|\/)\.|\/_headers$/.test(path) });
  cpSync('tools/pages', temp, { recursive: true });
  // Avoid loading a second module graph in a new worker during PCB approval.
  // Keep a standalone file for the retry path and clients with an older runner.
  const layout = buildSync({
    entryPoints: ['site/pcb-layout-worker.mjs'],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    write: false,
    metafile: true,
  });
  assert.equal(layout.outputFiles.length, 1);
  assert.equal(Object.values(layout.metafile.outputs)[0].imports.length, 0);
  const source = layout.outputFiles[0].text,
    runner = temp + '/cad-runner.mjs';
  writeFileSync(temp + '/pcb-layout-worker.mjs', source);
  const marker = /\bconst\s+layoutSource\s*=\s*null\b/,
    original = read(runner);
  assert(marker.test(original), 'Check layout worker source placeholder');
  writeFileSync(
    runner,
    original.replace(marker, () => 'const layoutSource = ' + JSON.stringify(source)),
  );
  // Preserve compressed bytes even on CDNs which serve .gz as Content-Encoding: gzip.
  for (const file of [
    'kicad/images.tar.gz',
    'compiler/clang.wasm.gz',
    'model/Bench-01.layout.gz',
    'model/Bench-01-B.layout.gz',
    'model/Bench-01-display.layout.gz',
    'model/Bench-01-encoder-start.layout.gz',
    'model/Bench-01-encoder.layout.gz',
    'model/Bench-01-shift.layout.gz',
  ]) {
    renameSync(temp + '/' + file, temp + '/' + file + '.bin');
  }
  // Match the paths at the fetch boundary, without changing KiCad's virtual files.
  for (const [name, from, to] of [
    ['kicad-frame.js', 'images.tar.gz', 'images.tar.gz.bin'],
    ['compiler/build.js', 'clang.wasm.gz', 'clang.wasm.gz.bin'],
    ['pcb-editor.js', '.layout.gz', '.layout.gz.bin'],
    ['kicad/engine.sha256', '  images.tar.gz', '  images.tar.gz.bin'],
  ]) {
    const file = temp + '/' + name,
      source = read(file);
    assert.equal(source.split(from).length, 2, 'Expected one asset reference in ' + name);
    writeFileSync(file, source.replace(from, to));
  }
  let html = read(temp + '/index.html')
    .replace('<html lang="en">', '<html lang="en" data-hosted>')
    .replace('src="ui.js"', 'src="bootstrap.js"');
  assert(html.includes('data-hosted') && html.includes('src="bootstrap.js"'));
  if (demo) html = html.replace('data-hosted>', 'data-hosted data-demo>');
  if (includeFonts) {
    const dir = temp + '/fonts/desktop';
    mkdirSync(dir);
    for (const family of ['sans', 'serif', 'mono'])
      for (const style of ['normal', 'italic']) {
        const name = family + '-' + style + '.woff2';
        cpSync('.local/hosted-fonts/' + name, dir + '/' + name);
      }
    cpSync('.local/hosted-fonts/faces.css', dir + '/faces.css');
    html = html
      .replace('href="fonts/inter.woff2"', 'href="fonts/desktop/sans-normal.woff2"')
      .replace('href="fonts/jetbrains-mono.woff2"', 'href="fonts/desktop/mono-normal.woff2"')
      .replace('</head>', '<link rel="stylesheet" href="fonts/desktop/faces.css">\n</head>');
  }
  writeFileSync(temp + '/index.html', html);
  writeFileSync(temp + '/.nojekyll', '');
  rmSync('dist', { recursive: true, force: true });
  renameSync(temp, 'dist');
  console.log(
    'Built dist/ for ' +
      (demo ? 'the demo server' : 'GitHub Pages') +
      ' · ' +
      (includeFonts
        ? 'includes Claude Desktop fonts (visible on the published branch)'
        : 'bundled open fonts'),
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
