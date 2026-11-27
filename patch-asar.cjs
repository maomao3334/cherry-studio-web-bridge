'use strict';
const fs = require('original-fs');
const { createHash } = require('node:crypto');
const source = process.argv[2];
const archive = fs.readFileSync(source);
const headerSize = archive.readUInt32LE(4);
const header = JSON.parse(archive.subarray(16, 16 + archive.readUInt32LE(12)));
const body = archive.subarray(8 + headerSize);
const pkg = header.files['package.json'];
const main = header.files.out.files.main.files;
const original = JSON.parse(body.subarray(Number(pkg.offset), Number(pkg.offset) + pkg.size));
if (original.main !== './out/main/main.js' || main['web-entry.js']) throw new Error('Unsupported ASAR entry');
original.main = './out/main/web-entry.js';
const pkgBytes = Buffer.from(JSON.stringify(original));
const entry = Buffer.from("'use strict';\nrequire(process.env.CS_BRIDGE);\nrequire('./main.js');\n");
function metadata(bytes, offset) {
  const hash = createHash('sha256').update(bytes).digest('hex');
  return { size: bytes.length, offset: String(offset), integrity: { algorithm: 'SHA256', hash, blockSize: 4194304, blocks: [hash] } };
}
header.files['package.json'] = metadata(pkgBytes, body.length);
main['web-entry.js'] = metadata(entry, body.length + pkgBytes.length);
const sqlite = header.files.node_modules.files['better-sqlite3'].files.prebuilds.files['linux-x64.node'];
const native = fs.readFileSync(`${source}.unpacked/node_modules/better-sqlite3/prebuilds/linux-x64.node`);
const expected = 'd5cc958baeea3ded86f8f62b689c843f1c92feef65454b0d69f9728cc6c5ae8d';
const actual = createHash('sha256').update(native).digest('hex');
if (!sqlite.unpacked || actual !== expected || native.length !== 2194512) throw new Error('Unexpected SQLite native binary');
const { size, integrity } = metadata(native, 0);
Object.assign(sqlite, { size, integrity });
const json = Buffer.from(JSON.stringify(header));
const paddedLength = Math.ceil(json.length / 4) * 4;
const prefix = Buffer.alloc(16);
prefix.writeUInt32LE(4, 0);
prefix.writeUInt32LE(8 + paddedLength, 4);
prefix.writeUInt32LE(4 + paddedLength, 8);
prefix.writeUInt32LE(json.length, 12);
const output = `${source}.tmp`;
const fd = fs.openSync(output, 'wx');
try {
  for (const bytes of [prefix, json, Buffer.alloc(paddedLength - json.length), body, pkgBytes, entry]) fs.writeFileSync(fd, bytes);
} finally {
  fs.closeSync(fd);
}
fs.renameSync(output, source);
