// Writes a .zip with nothing but node:zlib, so neither the site build nor a
// partner's hand-over needs the `zip` tool installed. Deflated members, UTF-8
// names, no zip64: plenty for a folder of drawings or requests.
//
//   zip([{ name: 'drawings/fox.svg', data: '<svg…' }])    -> Buffer
//   zipFolder('/path/to/out', 'drawings')                 -> Buffer of out/drawings/**

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

// A fixed date (1 January 2026, 00:00), so the same files always make the same zip.
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

/** A zip of `entries`: [{ name, data }], name being the path inside it, data a string or bytes. */
export function zip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const path = Buffer.from(name.replaceAll('\\', '/'), 'utf8');
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const deflated = deflateRawSync(raw, { level: 9 });
    const stored = deflated.length >= raw.length;
    const body = stored ? raw : deflated;

    // What the local header and the central directory both say about the member.
    const about = Buffer.alloc(26);
    about.writeUInt16LE(20, 0); // version needed
    about.writeUInt16LE(0x0800, 2); // names are UTF-8
    about.writeUInt16LE(stored ? 0 : 8, 4);
    about.writeUInt16LE(DOS_TIME, 6);
    about.writeUInt16LE(DOS_DATE, 8);
    about.writeUInt32LE(crc32(raw), 10);
    about.writeUInt32LE(body.length, 14);
    about.writeUInt32LE(raw.length, 18);
    about.writeUInt16LE(path.length, 22);
    about.writeUInt16LE(0, 24); // no extra field

    const local = Buffer.alloc(4);
    local.writeUInt32LE(0x04034b50, 0);
    parts.push(local, about, path, body);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4); // version made by
    about.copy(entry, 6);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, path);

    offset += 30 + path.length + body.length;
  }

  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

/** A zip of the folder `name` inside `parent`, every file under it, paths starting at `name/`. */
export function zipFolder(parent, name) {
  const entries = [];
  const walk = (relative) => {
    for (const item of readdirSync(join(parent, relative), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = `${relative}/${item.name}`;
      if (item.isDirectory()) walk(path);
      else if (item.isFile()) entries.push({ name: path, data: readFileSync(join(parent, path)) });
    }
  };
  walk(name);
  return zip(entries);
}
