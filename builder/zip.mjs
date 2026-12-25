import { crc32 } from 'node:zlib';

const LOCAL_ENTRY = 0x04034b50;
const CENTRAL_ENTRY = 0x02014b50;
const END_OF_ENTRIES = 0x06054b50;
const ZIP_VERSION = 20;
const UTF8_NAMES = 0x0800;
const STORED = 0;
const MIDNIGHT = 0;
const JANUARY_1_1980 = 0x0021;

function commonFields({ name, content }) {
  const fields = Buffer.alloc(26);
  fields.writeUInt16LE(ZIP_VERSION, 0);
  fields.writeUInt16LE(UTF8_NAMES, 2);
  fields.writeUInt16LE(STORED, 4);
  fields.writeUInt16LE(MIDNIGHT, 6);
  fields.writeUInt16LE(JANUARY_1_1980, 8);
  fields.writeUInt32LE(crc32(content), 10);
  fields.writeUInt32LE(content.length, 14);
  fields.writeUInt32LE(content.length, 18);
  fields.writeUInt16LE(Buffer.byteLength(name), 22);
  return fields;
}

function signature(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}

function centralEntry(file, offset) {
  const madeBy = Buffer.alloc(2);
  madeBy.writeUInt16LE(ZIP_VERSION);
  const rest = Buffer.alloc(14);
  rest.writeUInt32LE(offset, 10);
  return Buffer.concat([signature(CENTRAL_ENTRY), madeBy, commonFields(file), rest, Buffer.from(file.name)]);
}

function endOfEntries(count, size, offset) {
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_OF_ENTRIES, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return end;
}

export function repeatableZip(files) {
  const sorted = [...files].sort((a, b) => (a.name < b.name ? -1 : 1));
  const entries = [];
  const directory = [];
  let offset = 0;
  for (const file of sorted) {
    const entry = Buffer.concat([signature(LOCAL_ENTRY), commonFields(file), Buffer.from(file.name), file.content]);
    directory.push(centralEntry(file, offset));
    entries.push(entry);
    offset += entry.length;
  }
  const central = Buffer.concat(directory);
  return Buffer.concat([...entries, central, endOfEntries(sorted.length, central.length, offset)]);
}
