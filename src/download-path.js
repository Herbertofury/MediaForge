'use strict';

(function initMediaDownloadPath(root) {
  const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

  function sanitizeSegment(value, fallback = 'media', max = 90) {
    let s = String(value ?? '')
      .normalize('NFKC')
      .replace(/[<>:"/\\|?*\u0000-\u001F\u007F]/g, '_')
      .replace(/\s+/g, ' ')
      .replace(/[. ]+$/g, '')
      .trim()
      .slice(0, max)
      .replace(/[. ]+$/g, '');
    if (!s) s = fallback;
    if (WIN_RESERVED.test(s)) s = `_${s}`;
    return s;
  }

  function sanitizeFolder(raw) {
    return String(raw || '')
      .split(/[\\/]+/)
      .map((s) => sanitizeSegment(s, '', 60))
      .filter(Boolean)
      .slice(0, 5)
      .join('/');
  }

  function downloadPath(folder, leaf) {
    const prefix=sanitizeFolder(folder);
    return (prefix ? prefix+'/' : '')+leaf;
  }

  const api={sanitizeSegment,sanitizeFolder,downloadPath};
  if(typeof module==='object'&&module.exports)module.exports=api;
  root.MediaForgeDownloadPath=api;
})(globalThis);
