import { WASI, File, OpenFile, ConsoleStdout, PreopenDirectory, Directory } from './wasi/index.js';

const enc = new TextEncoder(),
  dec = new TextDecoder();
function directory(files) {
  const root = new PreopenDirectory('/', new Map());
  for (const [path, contents] of Object.entries(files)) {
    const parts = path.split('/'),
      last = parts.pop();
    let dir = root.dir;
    for (const key of parts) {
      if (!dir.contents.has(key)) dir.contents.set(key, new Directory([]));
      dir = dir.contents.get(key);
    }
    dir.contents.set(
      last,
      new File(typeof contents === 'string' ? enc.encode(contents) : contents),
    );
  }
  return root;
}
function run(module, args, files, warnings) {
  const out = new OpenFile(new File([]));
  let err = '';
  const wasi = new WASI(
    args,
    ['PWD=/', 'TMPDIR=/'],
    [
      new OpenFile(new File([])),
      out,
      new ConsoleStdout((b) => (err += dec.decode(b))),
      directory(files),
    ],
    { debug: false },
  );
  const instance = new WebAssembly.Instance(module, { wasi_snapshot_preview1: wasi.wasiImport });
  let code;
  try {
    code = wasi.start(instance);
  } catch (e) {
    throw Error(err || e.message);
  }
  const bytes = out.file.data;
  if (code || bytes[0] !== 127 || dec.decode(bytes.subarray(1, 4)) !== 'ELF')
    throw Error(err || args[0] + ' did not produce an ELF file.');
  if (err.trim()) warnings.push(err);
  return bytes;
}
export function link(module, sdk, source, warnings = []) {
  const obj = run(
    module,
    [
      'clang',
      '--target=xtensa-esp-elf',
      '-mcpu=esp32s3',
      '-fintegrated-as',
      '-Os',
      '-fno-builtin',
      '-std=gnu17',
      '-nostdinc',
      '-Wall',
      '-fno-color-diagnostics',
      '-ferror-limit=6',
      ...sdk.flags,
      '-c',
      '/main.c',
      '-o',
      '-',
    ],
    { ...sdk.headers, 'main.c': source },
    warnings,
  );
  return run(
    module,
    ['ld.lld', '-T', '/esp.ld', '/main.o', '-o', '-'],
    { 'main.o': obj, 'esp.ld': sdk.script },
    warnings,
  );
}

// Read the two linked Xtensa ELF sections into a fresh copy of the runtime.
// Addresses must match the reserved regions in runtime/main/main.c exactly.
export async function imageFor(elf, sdk, runtime) {
  const image = new Uint8Array(runtime.slice(0));
  const app = new DataView(image.buffer),
    obj = new DataView(elf.buffer, elf.byteOffset, elf.byteLength);
  const u32 = (i) => obj.getUint32(i, true),
    u16 = (i) => obj.getUint16(i, true);
  const segments = [];
  let offset = 24;
  for (let i = 0; i < image[1]; i++) {
    const addr = app.getUint32(offset, true),
      length = app.getUint32(offset + 4, true);
    offset += 8;
    segments.push({ addr, length, offset });
    offset += length;
  }
  const checksum = offset | 15;
  if (image[0] !== 0xe9 || image[23] !== 1 || checksum + 33 !== image.length || u16(18) !== 94)
    throw Error('Incompatible ESP32-S3 runtime or object.');
  const slots = new Map([
    [sdk.text, 32768],
    [sdk.data, 16384],
  ]);
  for (let i = 0; i < u16(48); i++) {
    const section = u32(32) + i * u16(46);
    const addr = u32(section + 12),
      start = u32(section + 16),
      size = u32(section + 20);
    if (!(u32(section + 8) & 2) || !size) continue;
    const slot = slots.get(addr);
    const parent = segments.find((s) => s.addr <= addr && addr + slot <= s.addr + s.length);
    if (!slot || !parent || size > slot || u32(section + 4) !== 1 || start + size > elf.length)
      throw Error('Unsupported firmware section. Use ordinary C code and data in main.c.');
    const target = parent.offset + addr - parent.addr;
    image.fill(0, target, target + slot);
    image.set(elf.subarray(start, start + size), target);
    slots.delete(addr);
  }
  if (slots.size || u32(24) < sdk.text || u32(24) >= sdk.text + 32768)
    throw Error('Define void app_main(void) to run this firmware.');
  let xor = 0xef;
  for (const s of segments) for (let i = 0; i < s.length; i++) xor ^= image[s.offset + i];
  image[checksum] = xor;
  const digest = await crypto.subtle.digest('SHA-256', image.subarray(0, checksum + 1));
  image.set(new Uint8Array(digest), checksum + 1);
  return image.buffer;
}
