'use strict';
// A held package smoke must never silently exercise the source checkout.
const path=require('node:path');
const {realpath}=require('node:fs/promises');
async function resolveGifRecoveryExtensionDir(repoRoot,env=process.env,canonicalize=realpath){
  const mode=env.MFGX_GIF_RECOVERY_MODE;
  const requested=env.MFGX_EXTENSION_DIR;
  if(mode==='source'){
    if(requested)throw Error('Standalone GIF source smoke does not accept MFGX_EXTENSION_DIR.');
    return canonicalize(repoRoot);
  }
  if(mode!==undefined&&mode!=='packaged')throw Error('Unknown GIF recovery smoke mode.');
  if(!requested||!path.isAbsolute(requested)){
    throw Error('GIF recovery needs an explicit absolute MFGX_EXTENSION_DIR, or MFGX_GIF_RECOVERY_MODE=source for standalone source smoke.');
  }
  const [source,extension]=await Promise.all([canonicalize(repoRoot),canonicalize(requested)]);
  const identity=p=>process.platform==='win32'?p.toLowerCase():p;
  if(identity(source)===identity(extension))throw Error('GIF recovery cannot use the source checkout as a packaged runtime.');
  return extension;
}
module.exports={resolveGifRecoveryExtensionDir};
