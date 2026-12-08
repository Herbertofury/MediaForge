const PREVIEW_FIELDS = new Set(['name','author','url','example','nextLink','pageElement']);
const HOOK_FIELDS = ['init','pagePre','pageInit','pageAction','iframeInit','delay','preloadImages','nextLinkByJs'];
export const MAX_RULE_FILE_BYTES = 512 * 1024;
const MAX_ROWS = 1000;
const own = (object, key) => Object.hasOwn(object, key);
const text = value => typeof value === 'string' && value.trim().length > 0;
const limited = (value, size) => typeof value === 'string' && value.length <= size;
const invalid = (index, name = '') => ({index, name, state:'invalid'});

export function inspectRuleCollection(input) {
  if (typeof input !== 'string' || input.length > MAX_RULE_FILE_BYTES) return {status:'too-large'};
  let parsed;
  try { parsed = JSON.parse(input.replace(/^\uFEFF/u,'')); }
  catch { return {status:'invalid-json'}; }
  if (!Array.isArray(parsed)) return {status:'expected-list'};
  if (parsed.length > MAX_ROWS) return {status:'too-many'};
  const counts = {candidate:0, original:0, review:0, invalid:0};
  const rows = parsed.map((row, index) => {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) return invalid(index);
    const keys = Object.keys(row);
    if (keys.length > 100) return invalid(index);
    const name = limited(row.name, 160) ? row.name.trim() : '';
    const hooks = HOOK_FIELDS.filter(key => own(row,key) && text(row[key]));
    if (hooks.length) return {index, name, state:'original', fields:hooks};
    const extra = keys.filter(key => !PREVIEW_FIELDS.has(key));
    if (extra.length) return {index, name, state:'review', fields:extra.slice(0,12).map(key=>key.slice(0,64))};
    if (!name || !text(row.url) || !text(row.nextLink) || !text(row.pageElement) ||
        !limited(row.url,2048) || !limited(row.nextLink,2048) || !limited(row.pageElement,2048) ||
        (own(row,'author') && !limited(row.author,160)) ||
        (own(row,'example') && !limited(row.example,2048))) return invalid(index,name);
    // Labels only. No URL regex, selector or hook is compiled or returned
    // as an instruction. Passing shape is not matching a live site.
    return {index, name, state:'candidate'};
  });
  for(const row of rows) counts[row.state]++;
  return {status:'reviewed', counts, rows};
}
