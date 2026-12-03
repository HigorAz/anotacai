import { crc32, deflateSync } from 'node:zlib';

// A small PNG made here as a PNG encoder makes one (signature, IHDR, IDAT, IEND with their checksums), so the
// tests need no real screenshot and no decoder. `say` makes a header that lies about the size, as a file put in by
// hand may.

const chunk = (type: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, sum]);
};

export function png(width: number, height: number, say = { width, height }): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(say.width, 0);
  header.writeUInt32BE(say.height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) rows.set([x * 40, y * 40, 200], y * (width * 3 + 1) + 1 + x * 3);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
