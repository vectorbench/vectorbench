// Reads a .zip in the browser, with nothing but DecompressionStream: enough
// for a folder of drawings zipped by any ordinary tool (stored or deflated
// members, no encryption, no zip64). Used by /partners (src/partners.js).

const u16 = (view, at) => view.getUint16(at, true);
const u32 = (view, at) => view.getUint32(at, true);

export class ZipError extends Error {}

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * The files in a zip (a Blob, File or ArrayBuffer), directories left out:
 * [{ name, size, text() }]. `name` is the path inside the zip; `size` its
 * size unpacked. Throws ZipError if it isn't a zip we can read.
 */
export async function unzip(source) {
  const buffer = source instanceof ArrayBuffer ? source : await source.arrayBuffer();
  const view = new DataView(buffer);
  // The end-of-central-directory record is the last thing in the file, bar a comment.
  let end = -1;
  for (let at = buffer.byteLength - 22; at >= Math.max(0, buffer.byteLength - 65_557); at--) {
    if (u32(view, at) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new ZipError('That isn’t a zip file we can read.');
  const total = u16(view, end + 10);
  let at = u32(view, end + 16);
  const decoder = new TextDecoder();
  const files = [];
  for (let i = 0; i < total; i++) {
    if (at + 46 > buffer.byteLength || u32(view, at) !== 0x02014b50) throw new ZipError('That zip file is damaged.');
    const flags = u16(view, at + 8);
    const method = u16(view, at + 10);
    const packed = u32(view, at + 20);
    const size = u32(view, at + 24);
    const nameLength = u16(view, at + 28);
    const local = u32(view, at + 42);
    const name = decoder.decode(new Uint8Array(buffer, at + 46, nameLength));
    at += 46 + nameLength + u16(view, at + 30) + u16(view, at + 32);
    if (name.endsWith('/')) continue;
    files.push({
      name,
      size,
      async text() {
        if (flags & 1) throw new ZipError(`${name} is encrypted.`);
        if (local + 30 > buffer.byteLength || u32(view, local) !== 0x04034b50) throw new ZipError('That zip file is damaged.');
        const start = local + 30 + u16(view, local + 26) + u16(view, local + 28);
        const bytes = new Uint8Array(buffer, start, packed);
        if (method === 0) return decoder.decode(bytes);
        if (method !== 8) throw new ZipError(`${name} is packed in a way we can’t read. Zip it again with an ordinary zip tool.`);
        return decoder.decode(await inflate(bytes));
      },
    });
  }
  return files;
}
