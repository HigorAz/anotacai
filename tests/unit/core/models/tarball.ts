export type Member = {
  name: string;
  body?: string;
  type?: string; // '0' file, '5' folder, '2' link and so on
  link?: string;
  prefix?: string;
  size?: string; // the raw field, to write a wrong one
  magic?: string;
  checksum?: number;
};

function member(m: Member): Buffer {
  const body = Buffer.from(m.body ?? '');
  const header = Buffer.alloc(512);
  header.write(m.name, 0, 100, 'utf8');
  header.write('0000644\0' + '0000000\0' + '0000000\0', 100, 'latin1');
  header.write(m.size ?? `${body.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'latin1');
  header.write('00000000000\0', 136, 'latin1');
  header.write('        ', 148, 'latin1');
  header.write(m.type ?? '0', 156, 'latin1');
  header.write(m.link ?? '', 157, 100, 'latin1');
  header.write(m.magic ?? 'ustar\x0000', 257, 'latin1');
  header.write(m.prefix ?? '', 345, 155, 'latin1');
  const sum = m.checksum ?? header.reduce((a, b) => a + b, 0);
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  const padded = Buffer.alloc(Math.ceil(body.length / 512) * 512);
  body.copy(padded);
  return Buffer.concat([header, padded]);
}

/** A tar file, written byte by byte so that a test can also write a wrong one. */
export function tarball(members: Member[], end = 1024): Buffer {
  return Buffer.concat([...members.map(member), Buffer.alloc(end)]);
}
