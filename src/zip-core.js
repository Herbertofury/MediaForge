(function (root) {
  'use strict';

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(data) {
    let c = 0xffffffff;
    for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  // Windows device names are reserved even with extensions or inside folders.
  // NFKC also converts the superscript port digits to ordinary digits.
  const DEVICE_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?: *\.|$)/i;
  function portableComponent(part) {
    return DEVICE_NAME.test(part) ? '_' + part : part;
  }

  function normalizedParts(raw) {
    return String(raw || '')
      // Compatibility normalization can introduce path separators. Do it before
      // splitting so fullwidth slash/backslash cannot hide traversal segments.
      .normalize('NFKC')
      .replace(/\\/g, '/')
      .split('/')
      .map((part) => part.replace(/[<>:"|?*\u0000-\u001f\u007f]/g, '_').replace(/[. ]+$/g, '').trim())
      .filter((part) => part && part !== '.' && part !== '..');
  }

  function cappedParts(path) {
    return path.slice(0, 240)
      .split('/').map((part) => part.replace(/[. ]+$/g, ''))
      .filter(Boolean);
  }

  function sanitizePath(raw, fallback = 'media.bin') {
    let parts = normalizedParts(raw);
    if (!parts.length) parts = normalizedParts(fallback);
    // Protect components before capping, then recheck the capped components:
    // truncation itself can turn a longer name into a reserved name.
    const capped = cappedParts(parts.map(portableComponent).join('/'));
    // The protection prefix can add a character to the truncated final part.
    // Reapply the cap and trailing-dot/space cleanup without losing the prefix.
    return cappedParts(capped.map(portableComponent).join('/')).join('/') || 'media.bin';
  }

  function dosDateTime(date = new Date()) {
    const year = Math.max(1980, Math.min(2107, date.getFullYear()));
    const time = ((date.getHours() & 31) << 11) | ((date.getMinutes() & 63) << 5) | ((Math.floor(date.getSeconds() / 2)) & 31);
    const day = ((year - 1980) << 9) | (((date.getMonth() + 1) & 15) << 5) | (date.getDate() & 31);
    return { time, date: day };
  }

  function u16(value) {
    const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, value >>> 0, true); return b;
  }
  function u32(value) {
    const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, value >>> 0, true); return b;
  }
  function concat(parts) {
    const size = parts.reduce((n, p) => n + p.byteLength, 0);
    const out = new Uint8Array(size); let offset = 0;
    for (const part of parts) { out.set(part, offset); offset += part.byteLength; }
    return out;
  }

  function localHeader(nameBytes, size, crc, stamp) {
    return concat([
      u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(stamp.time), u16(stamp.date),
      u32(crc), u32(size), u32(size), u16(nameBytes.length), u16(0), nameBytes
    ]);
  }

  function centralHeader(nameBytes, size, crc, stamp, offset) {
    return concat([
      u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(stamp.time), u16(stamp.date),
      u32(crc), u32(size), u32(size), u16(nameBytes.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), nameBytes
    ]);
  }

  // A stored ZIP must describe one unambiguous file namespace.
  // Validate all sanitized names before reading payloads or constructing Blob.
  function validateFileNamespace(names) {
    const root = new Map();
    for (const name of names) {
      const parts = name.split('/');
      let children = root;
      for (let i = 0; i < parts.length; i++) {
        const key = parts[i].toLowerCase();
        const existing = children.get(key);
        if (i === parts.length - 1) {
          if (existing !== undefined) throw new Error('Duplicate or conflicting ZIP path after sanitization.');
          children.set(key, null);
        } else {
          if (existing === null) throw new Error('Duplicate or conflicting ZIP path after sanitization.');
          if (existing === undefined) children.set(key, new Map());
          children = children.get(key);
        }
      }
    }
  }

  function buildStoredZip(files, options = {}) {
    if (!Array.isArray(files) || !files.length) throw new Error('ZIP needs at least one file.');
    if (files.length > 65535) throw new Error('This ZIP would exceed the classic ZIP file-count limit.');
    const names = files.map(file => sanitizePath(file.name, 'media.bin'));
    validateFileNamespace(names);
    const encoder = new TextEncoder();
    const stamp = dosDateTime(options.date || new Date());
    const localParts = [];
    const centralParts = [];
    let localOffset = 0;

    for (const [index, file] of files.entries()) {
      const data = file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data || 0);
      if (data.byteLength > 0xffffffff) throw new Error('A file exceeds the 4 GiB classic ZIP limit.');
      const name = names[index];
      const nameBytes = encoder.encode(name);
      if (nameBytes.length > 65535) throw new Error('A ZIP filename is too long.');
      const crc = crc32(data);
      const head = localHeader(nameBytes, data.byteLength, crc, stamp);
      localParts.push(head, data);
      centralParts.push(centralHeader(nameBytes, data.byteLength, crc, stamp, localOffset));
      localOffset += head.byteLength + data.byteLength;
      if (localOffset > 0xffffffff) throw new Error('This archive exceeds the classic ZIP 4 GiB offset limit.');
    }

    const centralSize = centralParts.reduce((n, p) => n + p.byteLength, 0);
    if (centralSize > 0xffffffff) throw new Error('ZIP central directory is too large.');
    const end = concat([
      u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length),
      u32(centralSize), u32(localOffset), u16(0)
    ]);
    return new Blob([...localParts, ...centralParts, end], { type: 'application/zip' });
  }

  const api = { crc32, sanitizePath, dosDateTime, buildStoredZip };
  root.MediaForgeZipCore = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
