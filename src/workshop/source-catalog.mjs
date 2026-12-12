// Curated reference metadata only. No upstream code, assets, or runtime registration.
const hoothin = 'e12c9192996c81451c88a85d47950e38104f9b1d';
const searchJumper = '1d58de1ccd563c54f9fa72a7d38515af65aac34b';
const rows = [
  ['picviewer', 'Picviewer CE+', 'NLF, ywzhaiqi & Hoothin', 'Images', '2026.9.29.1', 'Reuse not established',
    'View, zoom, rotate and batch-save images.', 'Existing optional toolbar bridge; no Workshop execution.',
    hoothin, 'Picviewer CE+/Picviewer CE+.user.js', 'https://pv.hoothin.com/'],
  ['pagetual', 'Pagetual', 'Hoothin', 'Browsing', '1.9.37.134', 'MPL-2.0',
    'Follow page sequences and bring the next page into view.', 'Local rule review and explicit same-site next-link navigation in chapter drafts. No automatic pagination.',
    hoothin, 'Pagetual/pagetual.user.js', '#rules'],
  ['searchjumper', 'SearchJumper', 'Hoothin', 'Browsing', '1.9.33', 'MPL-2.0 script header',
    'Send selected text to configured search engines.', 'Native preview: review selected text, then choose DuckDuckGo or Wikipedia. No original script execution.',
    searchJumper, 'searchJumper.user.js', '#selection-search'],
  ['downloadallcontent', 'DownloadAllContent', 'Hoothin', 'Downloads', '2.8.3.19', 'MIT script header',
    'Collect ordered chapter text into a local download.', 'Native preview: review selected text and save an ordered local draft. No automatic page following.',
    hoothin, 'DownloadAllContent/DownloadAllContent.user.js', '#chapter-export'],
  ['x-downloader', 'X-Downloader-Script', 'Hoothin', 'Downloads', '2025-08-18', 'MIT script header',
    'Save images and videos from X posts.', 'MediaForge has separate X media tools; parity is not verified.',
    hoothin, 'X-Downloader/X-Downloader.user.js'],
  ['easy-offline', 'Easy Offline', 'Hoothin', 'Downloads', '1.9.41', 'MIT script header',
    'Hand supported download links to an offline download service.', 'Source reference only; no service connections.',
    hoothin, 'Easy offline/Easy offline.user.js'],
  ['true-url', 'True URL downloads', 'Yulei, Hoothin', 'Downloads', '1.22.16.1', 'MIT script header',
    'Resolve supported indirect links to their direct download URL.', 'Source reference only; no rule is run by Workshop.',
    hoothin, 'True URL downloads/True URL downloads.user.js']
];

export const entries = Object.freeze(rows.map(([id, name, author, category, version, license, description, compatibility, revision, path, extra]) => {
  const repo = revision === searchJumper ? 'SearchJumper' : 'UserScripts';
  const source = 'https://github.com/hoothin/' + repo + '/blob/' + revision + '/' + path.split('/').map(encodeURIComponent).join('/');
  return Object.freeze({id, name, author, category, version, license, description, compatibility, revision, source, extra});
}));

export function findEntries(query, category = 'all') {
  const words = String(query).slice(0, 160).trim().toLocaleLowerCase('en').split(/\s+/u).filter(Boolean);
  return entries.filter(entry => (category === 'all' || entry.category === category) &&
    words.every(word => [entry.name, entry.author, entry.category, entry.description, entry.version].join(' ').toLocaleLowerCase('en').includes(word)));
}
