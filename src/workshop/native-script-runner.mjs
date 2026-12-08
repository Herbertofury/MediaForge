import { inspectUserscriptMetadata } from './script-metadata.js';

export const MAX_NATIVE_SCRIPT_BYTES = 256 * 1024;
const idPrefix = 'mfgx-reviewed-';
const descriptive = new Set([
  'name','namespace','version','description','author','copyright','license','tag',
  'match','exclude-match','grant','run-at','noframes',
]);
const schedules = new Set(['document-start','document-end','document-idle']);

function scope(origin) {
  const parsed = new URL(origin);
  // HTTP is reserved for the loopback acceptance fixture, never a remote host.
  if (parsed.origin !== origin || parsed.port ||
      !(parsed.protocol === 'https:' || parsed.origin === 'http://127.0.0.1') ||
      !/^[a-z0-9.-]+$/u.test(parsed.hostname)) throw Error('Invalid exact site');
  return parsed.origin;
}

function patterns(values, site) {
  if (values.length > 32) throw Error('Too many site patterns');
  const prefix = site + '/';
  for (const pattern of values) {
    if (!pattern.startsWith(prefix) ||
        !/^[a-zA-Z0-9_~!$&'()+,;=@%.*\/-]*$/u.test(pattern.slice(prefix.length))) {
      throw Error('Only exact accepted host and path patterns are supported');
    }
  }
  return [...new Set(values)];
}

export async function reviewNativeScript(buffer, site) {
  if (!(buffer instanceof ArrayBuffer) || !buffer.byteLength || buffer.byteLength > MAX_NATIVE_SCRIPT_BYTES) {
    throw Error('Choose a local script of up to 256 KiB');
  }
  const origin = scope(site);
  const bytes = buffer.slice(0);
  const code = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const rules = inspectUserscriptMetadata(code);
  if (rules.status !== 'ok' || rules.fields.name?.length !== 1 || rules.unknown.length ||
      Object.keys(rules.fields).some(key => !descriptive.has(key) && !/^(name|description):/.test(key))) {
    throw Error('This preview cannot honor one or more script declarations');
  }
  if (rules.fields.grant?.length !== 1 || rules.fields.grant[0] !== 'none') {
    throw Error('This preview requires an explicit @grant none');
  }
  const matches = patterns(rules.fields.match ?? [], origin);
  if (!matches.length) throw Error('Declare at least one exact-site @match');
  const excludeMatches = patterns(rules.fields['exclude-match'] ?? [], origin);
  const requested = rules.fields['run-at'] ?? [];
  const timing = requested[0] ?? 'document-idle';
  if (requested.length > 1 || !schedules.has(timing)) throw Error('Unsupported startup timing');
  const runAt = timing.replace('-', '_');
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map(n => n.toString(16).padStart(2,'0')).join('');
  return {
    name:rules.fields.name[0], origin, digest,
    registration:{
      id:idPrefix + digest, world:'USER_SCRIPT', allFrames:false, matches, excludeMatches, runAt,
      js:[{code}],
    }
  };
}

// The user-facing caller must separately request and obtain browser site
// permission from an explicit gesture. This function never requests access,
// expands scope, silently replaces an existing registration, or uses another
// injection API if browser User Scripts is unavailable.
export async function activateReviewedNativeScript({api, permissions, bytes, expectedDigest, origin}) {
  const plan = await reviewNativeScript(bytes, origin);
  if (expectedDigest !== plan.digest) throw Error('The reviewed script bytes changed');
  if (!await permissions.contains({origins:[plan.origin + '/*']})) throw Error('Site access has not been granted');
  const id = plan.registration.id;
  await api.register([plan.registration]);
  return id;
}

export async function deactivateReviewedNativeScript(api, id) {
  if (typeof id !== 'string' || !/^mfgx-reviewed-[0-9a-f]{64}$/u.test(id)) {
    throw Error('A reviewed script ID is required');
  }
  await api.unregister({ids:[id]});
}
