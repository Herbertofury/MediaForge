'use strict';
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');

async function main() {
  assert.ok(process.env.MFGX_EXTENSION_DIR, 'Use an unpacked test ZIP');
  const extension = path.resolve(process.env.MFGX_EXTENSION_DIR);
  const owner = await fs.mkdtemp(path.join(path.resolve(process.env.MFGX_TEMP_ROOT || os.tmpdir()), 'mfgx-workshop-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(owner, {
      headless: true, viewport: {width: 1120, height: 840}, reducedMotion: 'reduce',
      downloadsPath:path.join(owner,'playwright-downloads'),
      ...(process.env.CHROMIUM ? {executablePath: process.env.CHROMIUM} : {channel: 'chromium'}),
      args: ['--disable-extensions-except='+extension, '--load-extension='+extension]
    });
    const service = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const origin = new URL(service.url()).origin;
    // URL.origin for extension URLs is "null" in Node's URL implementation.
    assert.equal(new URL(service.url()).protocol, 'chrome-extension:');
    assert.ok(origin === 'null' || origin.startsWith('chrome-extension://'));
    const prefix = 'chrome-extension://' + new URL(service.url()).hostname;
    const attempts = [];
    // Built-in startup tabs (such as Opera's GX Corner) can load even with
    // extensions disabled. Block them too, but don't attribute their page
    // traffic to the extension. Unknown-frame or worker requests still count.
    const startupPages = new Set(context.pages());
    await context.route(/^https?:\/\//, route => {
      let fromStartup = false;
      try { fromStartup = startupPages.has(route.request().frame().page()); } catch {}
      if (!fromStartup) attempts.push(route.request().url());
      return route.abort();
    });
    const panel = await context.newPage();
    await panel.setViewportSize({width: 320, height: 640});
    await panel.goto(prefix+'/sidepanel.html');
    assert.equal(await panel.getByRole('button', {name:'Settings', exact:true}).count(), 1);
    const [page] = await Promise.all([
      context.waitForEvent('page'),
      panel.getByRole('link',{name:/Script Workshop/}).click()
    ]);
    await page.getByRole('heading',{name:'Discover',exact:true}).waitFor();
    await page.setViewportSize({width: 375, height: 800});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.getByRole('heading',{name:'Picviewer CE+',exact:true}).waitFor();
    await page.getByText('7 local listings',{exact:true}).waitFor();
    await page.setViewportSize({width: 320, height: 640});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const density=page.getByRole('checkbox',{name:'Compact catalog',exact:true});
    const firstArt=page.locator('.catalog .listing-art').first();
    const normalHeight=await firstArt.evaluate(node=>node.getBoundingClientRect().height);
    assert.equal(await density.isChecked(),false);
    assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).backgroundColor),'rgb(0, 0, 0)');
    await density.focus();
    await page.keyboard.press('Space');
    assert.equal(await density.isChecked(),true);
    assert.ok(await firstArt.evaluate(node=>node.getBoundingClientRect().height)<normalHeight);
    assert.equal(await page.getByText('7 local listings',{exact:true}).count(),1);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.reload();
    await density.waitFor();
    assert.equal(await density.isChecked(),true);
    if(process.env.MFGX_WORKSHOP_LAYOUT_SCREENSHOT){
      await page.locator('#discover-title').scrollIntoViewIfNeeded();
      await page.screenshot({path:process.env.MFGX_WORKSHOP_LAYOUT_SCREENSHOT});
    }
    await density.focus();
    await page.keyboard.press('Space');
    assert.equal(await density.isChecked(),false);
    console.log('Workshop catalog density: true-black default, smaller cards at 320 px, all listings and keyboard access retained across reload.');

    // Test text enlargement rather than changing device scale (which doesn't reflow).
    const reflowPanels=['view-profile','local-library','source-editor','performance'];
    await page.evaluate(ids=>{
      document.documentElement.style.fontSize='200%';
      for(const id of ids) document.getElementById(id).open=true;
    },reflowPanels);
    for(const width of [320,1120]){
      await page.setViewportSize({width,height:640});
      const reflow=await page.evaluate(()=>{
        const search=document.getElementById('catalog-search');
        const file=document.getElementById('source-editor-file');
        return {contained:document.documentElement.scrollWidth<=innerWidth,
          searchSize:parseFloat(getComputedStyle(search).fontSize),
          studioFileContained:file.getBoundingClientRect().right<=innerWidth};
      });
      assert.ok(reflow.contained&&reflow.studioFileContained,JSON.stringify({width,...reflow}));
      assert.ok(reflow.searchSize>=28,JSON.stringify({width,...reflow}));
    }
    await page.evaluate(ids=>{
      document.documentElement.style.removeProperty('font-size');
      for(const id of ids) document.getElementById(id).open=false;
    },reflowPanels);
    await page.setViewportSize({width:320,height:640});
    await page.emulateMedia({forcedColors:'active'});
    const galleryRadio=page.getByRole('radio',{name:'Gallery',exact:true});
    await galleryRadio.focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.getByRole('radio',{name:'List',exact:true}).isChecked(),true);
    assert.equal(await page.locator('.catalog').getAttribute('data-layout'),'list');
    const visibleFocus=await page.evaluate(()=>{
      const list=document.querySelector('.views input:focus-visible + span');
      const systemColor=document.createElement('span');
      systemColor.style.cssText='color:Highlight;forced-color-adjust:none';
      document.body.append(systemColor);
      const highlight=getComputedStyle(systemColor).color;
      systemColor.remove();
      if(!list)return false;
      const style=getComputedStyle(list);
      return style.outlineStyle==='solid' && style.outlineWidth==='2px' &&
        style.outlineColor===highlight && style.backgroundColor===highlight;
    });
    assert.ok(visibleFocus,'selected radio and keyboard focus must use the system highlight');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await galleryRadio.isChecked(),true);
    await page.getByRole('navigation',{name:'Workshop',exact:true}).getByRole('link',{name:'Inspect',exact:true}).focus();
    await page.keyboard.press('/');
    assert.equal(await page.locator('#catalog-search').evaluate(node=>node===document.activeElement),true);
    assert.ok(await page.locator('.search-field').evaluate(node=>{
      const style=getComputedStyle(node);
      return style.outlineStyle==='solid' && style.outlineWidth==='2px';
    }),'catalog search retained a visible keyboard focus ring in high contrast');
    await page.emulateMedia({forcedColors:'none'});
    console.log('Workshop accessibility: 200% text reflows at 320 and 1120 px; forced-colors keyboard layout and catalog search show focus.');
    const artContrast=await page.locator('.art-coordinate').evaluateAll(labels=>{
      const l=css=>Array.from(css.matchAll(/\d+(?:\.\d+)?/g),token=>Number(token[0])/255)
        .reduce((result,x,n)=>result+[.2126,.7152,.0722][n]*(x<=.04045?x/12.92:((x+.055)/1.055)**2.4),0);
      return labels.map(node=>{
        const {color,backgroundColor}=getComputedStyle(node);
        if(!color.startsWith('rgb(')||!backgroundColor.startsWith('rgb('))return 0;
        const value=[l(color),l(backgroundColor)].sort((a,b)=>b-a);
        return (value[0]+.05)/(value[1]+.05);
      });
    });
    assert.equal(artContrast.length,2);
    assert.ok(artContrast.every(value=>value>=4.5),'art labels need an opaque contrasting surface');
    console.log('Workshop art contrast: both narrow-layout labels stay readable over the illustration.');

    const prefs=page.locator('#view-profile');
    const label=prefs.getByText('Portable view settings',{exact:true});
    await label.click();
    const viewInput=prefs.getByLabel('Review a saved view profile',{exact:true});
    const sendProfile=record=>viewInput.setInputFiles({name:'prefs.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(record))});
    const profile={format:'mediaforge-workshop-view',version:1,settings:{layout:'list',compact:true,catalogShortcut:false}};
    const apply=prefs.getByRole('button',{name:'Apply view settings',exact:true});
    await sendProfile({...profile,scripts:[]});
    await prefs.getByText('Choose a Workshop view profile version 1.',{exact:true}).waitFor();
    assert.equal(await apply.isVisible(),false);
    await sendProfile(profile);
    await prefs.getByText('Review: List, compact, shortcut off. Nothing has changed.',{exact:true}).waitFor();
    assert.equal(await density.isChecked(),false);
    assert.equal(await page.locator('.catalog').getAttribute('data-layout'),'gallery');
    await page.evaluate(()=>{
      const original=Storage.prototype.setItem;
      globalThis.restoreWriteView=()=>{Storage.prototype.setItem=original;delete globalThis.restoreWriteView;};
      Storage.prototype.setItem=function(key,value){
        if(key==='mediaforge.workshop.view-profile.v1')throw new DOMException('Fixture storage refused','QuotaExceededError');
        return original.call(this,key,value);
      };
    });
    await apply.click();
    await prefs.getByText('View settings could not be saved. Nothing changed; you can retry.',{exact:true}).waitFor();
    assert.equal(await page.locator('.catalog').getAttribute('data-layout'),'gallery');
    assert.equal(await density.isChecked(),false);
    await page.evaluate(()=>globalThis.restoreWriteView());
    await apply.click();
    await prefs.getByText('View settings applied. Scripts and permissions were not changed.',{exact:true}).waitFor();
    await page.reload();
    await density.waitFor();
    assert.equal(await page.locator('.catalog').getAttribute('data-layout'),'list');
    assert.equal(await density.isChecked(),true);
    assert.equal(await page.getByRole('checkbox',{name:'Enable / shortcut for catalog search',exact:true}).isChecked(),false);
    await label.click();
    const viewDownloadDir=path.join(owner,'playwright-downloads');
    const beforeView=await page.evaluate(async()=> (await chrome.downloads.search({})).map(item=>item.id));
    await prefs.getByRole('button',{name:'Save view settings',exact:true}).click();
    await prefs.getByText('View settings saved.',{exact:true}).waitFor();
    const views=await page.evaluate(async before=>(await chrome.downloads.search({state:'complete'}))
      .filter(item=>!before.includes(item.id)).map(({filename,fileSize})=>({filename,fileSize})),beforeView);
    assert.equal(views.length,1);
    assert.ok(views[0].fileSize>0);
    const viewFiles=(await fs.readdir(viewDownloadDir,{withFileTypes:true})).filter(entry=>entry.isFile());
    assert.equal(viewFiles.length,1,'expected one file in the fixture-owned download folder');
    const savedView=await fs.readFile(path.join(viewDownloadDir,viewFiles[0].name));
    assert.equal(savedView.length,views[0].fileSize);
    assert.deepEqual(JSON.parse(savedView.toString('utf8')),profile);
    await sendProfile({...profile,settings:{layout:'gallery',compact:false,catalogShortcut:true}});
    await prefs.getByText('Review: Gallery, comfortable, shortcut on. Nothing has changed.',{exact:true}).waitFor();
    await apply.click();
    await prefs.getByText('View settings applied. Scripts and permissions were not changed.',{exact:true}).waitFor();
    await label.click();
    console.log('Workshop view profiles: rejects foreign settings, reviews before applying, recovers failed storage, preserves all three preferences, and saves exact JSON.');

    const appearance=page.locator('#workshop-appearance');
    const appearanceSummary=appearance.getByText('Workshop appearance',{exact:true});
    await appearanceSummary.focus();await page.keyboard.press('Enter');
    const accent=appearance.getByLabel('Accent color (hex)',{exact:true});
    const button=page.locator('.button-primary').first();
    const primaryColor=()=>button.evaluate(node=>getComputedStyle(node).backgroundColor);
    assert.equal(await primaryColor(),'rgb(255, 167, 143)');
    await accent.fill('#303030');await accent.press('Enter');
    await appearance.getByText('Pick a lighter accent so text and controls stay readable.',{exact:true}).waitFor();
    assert.equal(await primaryColor(),'rgb(255, 167, 143)');
    await accent.fill('#A9D2FF');
    await page.evaluate(()=>{
      const prev=Storage.prototype.setItem;
      window.allowAccentWrite=()=>{Storage.prototype.setItem=prev;delete window.allowAccentWrite;};
      Storage.prototype.setItem=function(key,value){
        if(key==='mediaforge.workshop.accent.v1')throw Error('Fixture could not write');
        return prev.call(this,key,value);
      };
    });
    await accent.press('Enter');
    await appearance.getByText('Accent could not be saved. The previous color stayed in place.',{exact:true}).waitFor();
    assert.equal(await primaryColor(),'rgb(255, 167, 143)');
    await page.evaluate(()=>window.allowAccentWrite());
    await accent.press('Enter');
    await appearance.getByText('Accent saved on this device.',{exact:true}).waitFor();
    await page.reload();
    await appearanceSummary.click();
    assert.equal(await accent.inputValue(),'#a9d2ff');
    assert.equal(await primaryColor(),'rgb(169, 210, 255)');
    assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).backgroundColor),'rgb(0, 0, 0)');
    await appearance.getByRole('button',{name:'Restore original accent',exact:true}).click();
    await appearance.getByText('Default accent restored.',{exact:true}).waitFor();
    assert.equal(await primaryColor(),'rgb(255, 167, 143)');
    await appearanceSummary.click();
    console.log('Workshop appearance: black background retained, readable custom accent persists, unsafe contrast refused, and reset works.');

    const workshopNav=page.getByRole('navigation',{name:'Workshop',exact:true});
    for(const [label,id] of [['Library','local-library'],['Studio','source-editor'],['Performance','performance']]){
      const link=workshopNav.getByRole('link',{name:label,exact:true});
      await link.focus();
      await page.keyboard.press('Enter');
      const section=page.locator('#'+id), summary=section.locator(':scope > summary');
      assert.equal(await section.evaluate(node=>node.open),true);
      assert.equal(await summary.evaluate(node=>node===document.activeElement),true);
      await page.keyboard.press('Space');
      assert.equal(await section.evaluate(node=>node.open),false);
    }
    const inspectorLink=workshopNav.getByRole('link',{name:'Inspect',exact:true});
    await inspectorLink.focus();
    await page.keyboard.press('/');
    const catalogSearch=page.getByRole('searchbox',{name:'Search the local catalog',exact:true});
    assert.equal(await catalogSearch.evaluate(node=>node===document.activeElement),true);
    const slashOpt=page.getByRole('checkbox',{name:'Enable / shortcut for catalog search',exact:true});
    await slashOpt.focus();
    await page.keyboard.press('Space');
    assert.equal(await slashOpt.isChecked(),false);
    await page.reload();
    await catalogSearch.waitFor();
    assert.equal(await slashOpt.isChecked(),false);
    assert.equal(await catalogSearch.getAttribute('aria-keyshortcuts'),null);
    assert.equal(await page.locator('#catalog-shortcut-key').isVisible(),false);
    await inspectorLink.focus();
    await page.keyboard.press('/');
    assert.equal(await inspectorLink.evaluate(node=>node===document.activeElement),true);
    await slashOpt.focus();
    await page.keyboard.press('Space');
    assert.equal(await slashOpt.isChecked(),true);
    await page.setViewportSize({width: 375, height: 800});
    console.log('Workshop keyboard access: compact jumps open and focus three work areas; the catalog shortcut stays disabled after reload.');
    await page.getByLabel('Script category',{exact:true}).selectOption('Downloads');
    await page.getByText('4 local listings',{exact:true}).waitFor();
    assert.equal(await page.getByRole('heading',{name:'Picviewer CE+',exact:true}).count(),0);
    await page.getByRole('searchbox').fill('Yulei direct');
    await page.getByText('1 local listing',{exact:true}).waitFor();
    const direct = page.locator('#true-url-card');
    await direct.getByText('Source & compatibility').click();
    await direct.getByText('1.22.16.1',{exact:true}).waitFor();
    assert.match(await direct.getByRole('link',{name:'View pinned source on GitHub'}).getAttribute('href'),/True%20URL%20downloads\.user\.js$/);
    await page.getByLabel('Script category',{exact:true}).selectOption('Browsing');
    await page.getByText('0 matching listings',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Clear filters',exact:true}).click();
    await page.getByText('7 local listings',{exact:true}).waitFor();

    await page.locator('#pagetual-card').getByRole('link',{name:'Review a local rule collection'}).click();
    assert.ok(await page.locator('#rules').evaluate(node=>node.open));
    await page.getByText('Review a Pagetual rule collection',{exact:true}).click();
    await page.getByRole('radio',{name:'List',exact:true}).focus();
    await page.keyboard.press('Space');
    assert.ok(await page.getByRole('radio',{name:'List',exact:true}).isChecked());
    await page.getByRole('searchbox').fill('not on this list');
    await page.getByText('0 matching listings',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Clear filters',exact:true}).click();
    await page.getByRole('heading',{name:'Picviewer CE+',exact:true}).waitFor();
    const fixture = '// ==UserScript==\n// @name Harmless preview\n// @match https://example.invalid/*\n// @require https://example.invalid/unused.js\n// ==/UserScript==\nwindow.workshopRanFixture = true;';
    await page.getByLabel('Userscript text',{exact:true}).fill(fixture);
    await page.getByRole('button',{name:'Inspect metadata',exact:true}).click();
    await page.getByText('https://example.invalid/unused.js',{exact:true}).waitFor();
    assert.equal(await page.evaluate(() => window.workshopRanFixture), undefined);
    const dependencies = fixture.replace('// ==/UserScript==', [
      '// @require https://example.invalid/unused.js#sha256=review',
      '// @require https://example.invalid/unused.js#sha256=review',
      '// @resource icon https://example.invalid/one.png',
      '// @resource icon https://example.invalid/two.png',
      '// ==/UserScript=='
    ].join('\n'));
    await page.getByLabel('Userscript text',{exact:true}).fill(dependencies);
    await page.getByRole('button',{name:'Inspect metadata',exact:true}).click();
    await page.getByText('Line 5: same literal @require URL as line 4, but the URL fragments differ; review integrity declarations.',{exact:true}).waitFor();
    await page.getByText('Line 6: identical @require declaration already appears on line 5.',{exact:true}).waitFor();
    await page.getByText('Line 8: this @resource name has a different target on line 7; review which target your manager uses.',{exact:true}).waitFor();
    assert.equal(await page.evaluate(() => window.workshopRanFixture), undefined);
    assert.deepEqual(attempts, [], 'dependency review did not request any declared URL');
    console.log('Workshop dependency review: repeated and conflicting declarations are shown by source line without executing or fetching.');

    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('mediaforge.workshop.view-profile.v1')).layout), 'list');
    await page.reload();
    await page.getByRole('heading',{name:'Picviewer CE+',exact:true}).waitFor();
    assert.ok(await page.getByRole('radio',{name:'List',exact:true}).isChecked());
    assert.equal(await page.getByLabel('Userscript text',{exact:true}).inputValue(), '');
    await page.setViewportSize({width: 1120, height: 840});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.getByText('My inactive scripts',{exact:true}).click();
    const copyFile=page.getByLabel('Local userscript file',{exact:true});
    const saveCopy=page.getByRole('button',{name:'Save inactive copy',exact:true});
    const original=Buffer.from('\ufeff// ==UserScript==\r\n// @name Stored example\r\n// @version 2.1\r\n// @require https://example.invalid/never-load.js\r\n// ==/UserScript==\r\nwindow.libraryRan = 1;\r\n');
    const importCopy=(name,buffer)=>copyFile.setInputFiles({name,buffer,mimeType:'text/javascript'});
    await importCopy('source.user.js',original);
    await page.getByText('Ready to save an inactive copy. Nothing has been installed.',{exact:true}).waitFor();
    assert.equal(await page.locator('#local-library-rows li').count(),0);
    await saveCopy.click();
    await page.getByText('Saved inactive copy in this browser.',{exact:true}).waitFor();
    assert.equal(await page.locator('#local-library-rows li').count(),1);
    await importCopy('renamed.user.js',original);
    await saveCopy.click();
    await page.getByText('These exact bytes are already saved.',{exact:true}).waitFor();
    assert.equal(await page.locator('#local-library-rows li').count(),1);
    await page.reload();
    await page.getByText('My inactive scripts',{exact:true}).click();
    await page.getByText('Version 2.1 · Inactive',{exact:false}).waitFor();
    const [copy]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Download copy of Stored example',exact:true}).click()]);
    assert.deepEqual(await fs.readFile(await copy.path()),original);
    await page.getByRole('button',{name:'Use as current header of Stored example',exact:true}).click();
    await page.getByText(/^Current header loaded from your inactive library/).waitFor();
    const importedHeader=page.getByLabel('Current metadata',{exact:true});
    const proposedHeader=page.getByLabel('Proposed metadata',{exact:true});
    assert.match(await importedHeader.inputValue(),/@version 2\.1/);
    assert.doesNotMatch(await importedHeader.inputValue(),/libraryRan/);
    assert.equal(await page.locator(':focus').getAttribute('id'),'proposed-script');
    const proposedFile = page.locator('#proposed-file');
    const selectProposed = buffer => proposedFile.setInputFiles({name:'candidate.user.js',buffer,mimeType:'text/javascript'});
    const goodProposedBytes = Buffer.from((await importedHeader.inputValue()).replace('@version 2.1','@version 2.2')+'\nwindow.proposedRan = 1;');
    await selectProposed(goodProposedBytes);
    await page.getByText('Proposed header loaded. No script was saved or run.',{exact:true}).waitFor();
    assert.doesNotMatch(await proposedHeader.inputValue(),/proposedRan/);
    assert.equal(await page.evaluate(()=>window.proposedRan),undefined);
    assert.equal(await page.locator('#local-library-rows li').count(),1);
    const goodProposed = await proposedHeader.inputValue();
    const rebindGoodProposed = async () => {
      await selectProposed(goodProposedBytes);
      await page.getByText('Proposed header loaded. No script was saved or run.',{exact:true}).waitFor();
      await page.getByRole('button',{name:'Compare declarations',exact:true}).click();
      assert.equal(await page.getByRole('button',{name:'Keep proposed copy inactive',exact:true}).count(),1);
    };
    const compareAfterRejectedFile = async () => {
      assert.equal(await proposedHeader.inputValue(),goodProposed);
      await page.getByRole('button',{name:'Compare declarations',exact:true}).click();
      await page.getByText('1 changed directive. 0 to review first.',{exact:true}).waitFor();
      assert.equal(await page.getByRole('button',{name:'Keep proposed copy inactive',exact:true}).count(),0);
      assert.equal(await page.getByText('Show file fingerprints',{exact:true}).count(),0);
      assert.equal(await page.locator('#local-library-rows li').count(),1);
    };
    await rebindGoodProposed();
    await selectProposed(Buffer.from([0xff,0xff]));
    await page.getByText(/Choose a complete UTF-8 file with a valid userscript header/).waitFor();
    await compareAfterRejectedFile();
    await rebindGoodProposed();
    await selectProposed(Buffer.alloc(256*1024+1,65));
    await page.getByText(/Choose a proposed userscript file between 1 byte and 256 KiB/).waitFor();
    await compareAfterRejectedFile();
    console.log('Workshop: rejected proposed-file replacements keep editable declarations but retire the old fingerprint and save action.');
    const compareDeclarations = page.getByRole('button',{name:'Compare declarations',exact:true});
    const changedBody = Buffer.from(original.toString('utf8').replace('libraryRan = 1','libraryRan = 2'));
    const evidence = page.locator('.compare-file-evidence');
    await selectProposed(changedBody);
    await page.getByText('Proposed header loaded. No script was saved or run.',{exact:true}).waitFor();
    await compareDeclarations.click();
    await page.getByText('No declaration changes found. Script code is not compared.',{exact:true}).waitFor();
    await evidence.getByText('File bytes changed.',{exact:true}).waitFor();
    await evidence.getByText('Show file fingerprints',{exact:true}).click();
    const digest = bytes => createHash('sha256').update(bytes).digest('hex');
    assert.deepEqual(await evidence.locator('code').allTextContents(),[digest(original),digest(changedBody)]);
    const retained = page.locator('#local-library-rows li').filter({hasText:digest(changedBody)});
    const keep = evidence.getByRole('button',{name:'Keep proposed copy inactive',exact:true});
    assert.equal(await retained.count(),0,'reviewing cannot save the proposal');
    await keep.click();
    await evidence.getByText('Both copies are saved separately. Nothing was installed or run.',{exact:true}).waitFor();
    await retained.waitFor();
    assert.equal(await page.locator('#local-library-rows li').count(),2);
    const [retainedDownload] = await Promise.all([
      page.waitForEvent('download'),
      retained.getByRole('button',{name:'Download copy of Stored example',exact:true}).click()
    ]);
    assert.deepEqual(await fs.readFile(await retainedDownload.path()),changedBody);
    await keep.click();
    await evidence.getByText('This exact copy is already saved. Nothing was changed.',{exact:true}).waitFor();
    assert.equal(await page.locator('#local-library-rows li').count(),2);
    const removeProposal=retained.getByRole('button',{name:'Remove saved copy of Stored example',exact:true});
    const reviewRemoval=page.getByRole('dialog',{name:'Remove inactive copy?',exact:true});
    await removeProposal.click();
    await reviewRemoval.getByText(new RegExp(digest(changedBody))).waitFor();
    assert.equal(await retained.count(),1);
    await page.keyboard.press('Escape');
    await page.getByText('Removal canceled. Nothing changed.',{exact:true}).waitFor();
    assert.equal(await removeProposal.evaluate(node=>node===document.activeElement),true);
    await removeProposal.click();
    await reviewRemoval.getByRole('button',{name:'Remove inactive copy',exact:true}).click();
    const undoRemoval=page.getByRole('button',{name:'Undo last removal',exact:true});
    await undoRemoval.waitFor();
    await retained.waitFor({state:'detached'});
    await undoRemoval.click();
    await page.getByText(/^Removal undone. The exact inactive copy is back/).waitFor();
    const [restoredCopy]=await Promise.all([page.waitForEvent('download'),
      retained.getByRole('button',{name:'Download copy of Stored example',exact:true}).click()]);
    assert.deepEqual(await fs.readFile(await restoredCopy.path()),changedBody);
    await removeProposal.click();
    await reviewRemoval.getByRole('button',{name:'Remove inactive copy',exact:true}).click();
    await retained.waitFor({state:'detached'});
    console.log('Workshop review and Undo: cancellation changes nothing; a confirmed removal restores the exact inactive bytes on Undo.');
    await page.getByText('Back up or restore inactive copies',{exact:true}).click();
    const backupFile=page.getByLabel('Choose a Workshop backup',{exact:true});
    const backupRestore=page.getByRole('button',{name:'Restore inactive copies',exact:true});
    const libraryRows=page.locator('#local-library-rows li');
    const saveLibrary=page.getByRole('button',{name:'Download library backup',exact:true});
    await page.evaluate(()=>{
      const api=chrome.downloads, original=api.download;
      api.download=(...args)=>{
        api.download=original;
        return Promise.reject(new Error('Fixture browser refused this download.'));
      };
    });
    await saveLibrary.click();
    await page.getByText(/Backup save not confirmed.*Fixture browser refused/).waitFor();
    assert.equal(await libraryRows.count(),1);
    const [oneFile]=await Promise.all([page.waitForEvent('download'),saveLibrary.click()]);
    await page.getByText('Backup saved. No approvals or settings included.',{exact:true}).waitFor();
    console.log('Workshop backup save: explicit browser failure allows retry without editing the library.');
    const networkBeforeBackup=attempts.length;
    const backup=JSON.parse(await fs.readFile(await oneFile.path(),'utf8'));
    assert.deepEqual(backup,{format:'mediaforge-inactive-library',version:1,files:[{sha256:digest(original),base64:original.toString('base64')}]});
    const uploadBackup=data=>backupFile.setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
    const second={sha256:digest(changedBody),base64:changedBody.toString('base64')};
    await uploadBackup({...backup,files:[second,{...backup.files[0],sha256:'0'.repeat(64)}]});
    await page.getByText('A backup file does not match its fingerprint. Nothing was restored.',{exact:true}).waitFor();
    assert.equal(await backupRestore.isEnabled(),false);
    assert.equal(await libraryRows.count(),1);
    const combined={...backup,files:[backup.files[0],second]};
    const expectedCount=page.getByLabel('Expected originals (optional)',{exact:true});
    const countStatus=page.locator('#backup-count-status');
    await expectedCount.fill('2');
    await uploadBackup(backup);
    await countStatus.getByText('Expected 2 originals, but this backup contains 1. Nothing was restored.',{exact:true}).waitFor();
    assert.equal(await backupRestore.isEnabled(),false);
    await page.locator('#backup-form').evaluate(form=>form.requestSubmit());
    assert.equal(await libraryRows.count(),1);
    await expectedCount.fill('1.5');
    await countStatus.getByText('Enter a whole number from 1 to 120, or leave this blank.',{exact:true}).waitFor();
    assert.equal(await backupRestore.isEnabled(),false);
    await expectedCount.fill('1');
    assert.equal(await backupRestore.isEnabled(),true,'corrected count unlocks same reviewed file');
    await page.getByText('Verify exact originals (optional)',{exact:true}).click();
    const fingerprintInventory=page.getByLabel('Expected SHA-256 fingerprints',{exact:true});
    const fingerprintStatus=page.locator('#backup-inventory-status');
    await fingerprintInventory.fill(second.sha256);
    await fingerprintStatus.getByText(/1 missing, 1 unexpected/).waitFor();
    assert.equal(await backupRestore.isEnabled(),false,'equal counts cannot approve a different original');
    await page.locator('#backup-form').evaluate(form=>form.requestSubmit());
    assert.equal(await libraryRows.count(),1);
    await fingerprintInventory.fill(backup.files[0].sha256.toUpperCase());
    await fingerprintStatus.getByText('The original matches the fingerprint inventory.',{exact:true}).waitFor();
    assert.equal(await backupRestore.isEnabled(),true,'correcting a fingerprint reuses the same reviewed backup');
    await fingerprintInventory.fill(backup.files[0].sha256+' private.user.js');
    assert.equal(await backupRestore.isEnabled(),false,'filenames are not parsed as part of an inventory');
    await fingerprintInventory.fill('');
    assert.equal(await backupRestore.isEnabled(),true);
    assert.deepEqual(attempts,[]);
    console.log('Workshop backup inventory: same-count substitution blocked, correcting it unlocks the same reviewed file, and no request.');
    await expectedCount.fill('2');
    assert.equal(await backupRestore.isEnabled(),false);
    console.log('Workshop backup count: a wrong or invalid total blocks restoration; correcting the total reuses the verified preview.');
    await page.evaluate(()=>{
      const NativeWorker=window.Worker;
      window.backupTermination=0;
      window.Worker=class extends NativeWorker {
        constructor(url,options){
          super(url,options);
          this.silent=String(url).endsWith('/backup-preview-worker.mjs');
          if(this.silent) window.Worker=NativeWorker;
        }
        postMessage(...args){if(!this.silent) super.postMessage(...args);}
        terminate(){
          if(this.silent) window.backupTermination++;
          super.terminate();
        }
      };
    });
    await uploadBackup(combined);
    const cancelBackupReview=page.getByRole('button',{name:'Cancel backup review',exact:true});
    await cancelBackupReview.focus();
    await page.getByText('Backup review timed out. Nothing was restored. Choose the file again to retry.',{exact:true})
      .waitFor({timeout:18000});
    assert.equal(await page.evaluate(()=>window.backupTermination),1);
    assert.equal(await page.evaluate(()=>document.activeElement?.id),'backup-file');
    assert.equal(await backupFile.evaluate(input=>input.files.length),0);
    assert.equal(await backupRestore.isEnabled(),false);
    assert.equal(await libraryRows.count(),1);
    await uploadBackup({...combined,approvals:[{}]});
    await page.getByText('Unsupported Workshop backup.',{exact:true}).waitFor();
    assert.equal(await backupRestore.isEnabled(),false);
    await uploadBackup(combined);
    await page.getByText('2 verified inactive copies. Review below; nothing has been restored.',{exact:false}).waitFor();
    assert.equal(await libraryRows.count(),1);
    await backupRestore.click();
    await page.getByText('1 restored inactive; 1 already saved. No scripts were installed.',{exact:true}).waitFor();
    await retained.waitFor();
    const [restoredFile]=await Promise.all([page.waitForEvent('download'),retained.getByRole('button',{name:'Download copy of Stored example',exact:true}).click()]);
    assert.deepEqual(await fs.readFile(await restoredFile.path()),changedBody);
    assert.equal(await page.evaluate(()=>window.libraryRan),undefined);
    assert.equal(attempts.length,networkBeforeBackup);
    await retained.getByRole('button',{name:'Remove saved copy of Stored example',exact:true}).click();
    await page.getByRole('dialog',{name:'Remove inactive copy?',exact:true}).getByRole('button',{name:'Remove inactive copy',exact:true}).click();
    await retained.waitFor({state:'detached'});
    console.log('Workshop library backup: exact bytes, whole-file validation, inactive merge, no approvals or network.');
    console.log('Workshop backup recovery: unresponsive worker terminated once, no partial restore, focus restored, same file retried.');
    const alternatives=[1,2].map(id=>Buffer.from('\uFEFF// ==UserScript==\r\n// @name Restore same-name example\r\n' +
      '// @namespace restore-local\r\n// @version 1\r\n// ==/UserScript==\r\nwindow.restoreFixtureRan='+id+';\r\n'));
    const shortlist={...combined,files:alternatives.map(bytes=>({sha256:digest(bytes),base64:bytes.toString('base64')}))};
    await uploadBackup(shortlist);
    const choiceGroup=page.getByRole('group',{name:'Originals to restore',exact:true});
    const allOriginals=choiceGroup.getByRole('checkbox',{name:'All verified originals',exact:true});
    await allOriginals.waitFor();
    assert.equal(await allOriginals.isChecked(),true);
    await allOriginals.focus();
    await page.keyboard.press('Space');
    assert.equal(await backupRestore.isEnabled(),false,'an empty review cannot be submitted');
    const chosenRestore=choiceGroup.getByRole('checkbox',{name:new RegExp(digest(alternatives[1]).slice(0,12))});
    await chosenRestore.focus();
    await page.keyboard.press('Space');
    assert.equal(await allOriginals.evaluate(node=>node.indeterminate),true);
    await expectedCount.fill('1');
    await countStatus.getByText('Expected 1 originals, but this backup contains 2. Nothing was restored.',{exact:true}).waitFor();
    assert.equal(await backupRestore.isEnabled(),false,'the expected count validates the archive rather than selected rows');
    await expectedCount.fill('2');
    assert.equal(await chosenRestore.isChecked(),true);
    await backupRestore.click();
    await page.getByText('1 restored inactive; 0 already saved. No scripts were installed.',{exact:true}).waitFor();
    const selective=libraryRows.filter({hasText:digest(alternatives[1])});
    assert.equal(await libraryRows.filter({hasText:digest(alternatives[0])}).count(),0);
    const [preserved]=await Promise.all([page.waitForEvent('download'),selective.getByRole('button',{name:/^Download copy of /}).click()]);
    assert.deepEqual(await fs.readFile(await preserved.path()),alternatives[1]);
    assert.equal(await page.evaluate(()=>window.restoreFixtureRan),undefined);
    assert.equal(attempts.length,networkBeforeBackup);
    await selective.getByRole('button',{name:/^Remove saved copy of /}).click();
    await page.getByRole('dialog',{name:'Remove inactive copy?',exact:true}).getByRole('button',{name:'Remove inactive copy',exact:true}).click();
    await selective.waitFor({state:'detached'});
    console.log('Workshop selective restore: keyboard chose one exact same-name original; whole-archive count stayed enforced, no unselected bytes installed or fetched.');
    const directOriginal=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),
      Buffer.from('// ==UserScript==\r\n// @name Direct Tampermonkey Fixture\r\n// @namespace local-test\r\n' +
        '// @grant none\r\n// ==/UserScript==\r\nthrow Error("must not run");\r\n')]);
    const tmRow={source:directOriginal.toString('base64'),enabled:true,storage:{private:'not copied'},
      resources:[{source:'https://example.invalid/no-migration-fetch'}]};
    const directBackup={version:'1',scripts:[tmRow],settings:{irrelevant:'brace } : \\"'}};
    await uploadBackup({...directBackup,scripts:[tmRow,tmRow]});
    await page.getByText(/duplicate script identity/).waitFor();
    assert.equal(await backupRestore.isEnabled(),false);
    const encodedShape=JSON.stringify(directBackup).replace('"version":"1"', '"version":"1", "\\u0076ersion" : "1"');
    await backupFile.setInputFiles({name:'ambiguous.json',mimeType:'application/json',buffer:Buffer.from(encodedShape)});
    await page.getByText(/duplicate JSON fields/).waitFor();
    assert.equal(await backupRestore.isEnabled(),false);
    await uploadBackup(directBackup);
    await page.getByText('Tampermonkey File export. Settings, values and permissions will not be restored.',{exact:true}).waitFor();
    assert.equal(await libraryRows.count(),1);
    await backupRestore.click();
    await page.getByText('1 restored inactive; 0 already saved. No scripts were installed.',{exact:true}).waitFor();
    const directRow=libraryRows.filter({hasText:digest(directOriginal)});
    const [directFile]=await Promise.all([page.waitForEvent('download'),directRow.getByRole('button',{name:/^Download copy of /}).click()]);
    assert.deepEqual(await fs.readFile(await directFile.path()),directOriginal);
    await directRow.getByRole('button',{name:/^Remove saved copy of /}).click();
    await page.getByRole('dialog',{name:'Remove inactive copy?',exact:true}).getByRole('button',{name:'Remove inactive copy',exact:true}).click();
    await directRow.waitFor({state:'detached'});
    assert.equal(attempts.length,networkBeforeBackup);
    console.log('Workshop direct Tampermonkey JSON: duplicate fields and identities refused; verified original BOM and CRLF bytes restored inactive.');
    const fmSource='// ==UserScript==\r\n// @name FireMonkey source fixture\r\n// @namespace local-test\r\n'+
      '// @match https://example.invalid/unused/*\r\n// ==/UserScript==\r\nwindow.fireMonkeyImportRan=true;\r\n';
    const fmOriginal=Buffer.from(fmSource);
    const fmPrefs={counter:true,sync:false,autoUpdateInterval:0,globalExclude:'',cspExclude:'',
      template:{css:'',js:'ignored-private-template'},'_FireMonkey source fixture':{
        name:'FireMonkey source fixture',js:fmSource,css:'',enabled:true,storage:{secret:'do-not-restore'}},
      '_Userstyle fixture':{name:'Userstyle fixture',css:'body{color:red}',enabled:true}};
    await expectedCount.fill('');
    await uploadBackup(fmPrefs);
    await page.getByText('FireMonkey Settings export. Settings, values and permissions will not be restored. 1 userstyle was skipped.',{exact:true}).waitFor();
    assert.equal(await libraryRows.count(),1,'preview cannot write a draft');
    await expectedCount.fill('2');
    assert.equal(await backupRestore.isEnabled(),false,'omitted styles cannot count as script originals');
    await expectedCount.fill('1');
    await backupRestore.click();
    await page.getByText('1 restored inactive; 0 already saved. No scripts were installed.',{exact:true}).waitFor();
    const fmRow=libraryRows.filter({hasText:digest(fmOriginal)});
    const [fmSave]=await Promise.all([page.waitForEvent('download'),fmRow.getByRole('button',{name:/^Download copy of /}).click()]);
    assert.deepEqual(await fs.readFile(await fmSave.path()),fmOriginal);
    assert.equal(await page.evaluate(()=>window.fireMonkeyImportRan),undefined);
    await fmRow.getByRole('button',{name:/^Remove saved copy of /}).click();
    await page.getByRole('dialog',{name:'Remove inactive copy?',exact:true}).getByRole('button',{name:'Remove inactive copy',exact:true}).click();
    await fmRow.waitFor({state:'detached'});
    assert.equal(attempts.length,networkBeforeBackup);
    console.log('Workshop FireMonkey source-shaped settings fixture: exact inactive script; style disclosed and excluded; no settings, execution or network.');
    if(process.env.MFGX_TM_ACTUAL_JSON){
      const expected=JSON.parse(await fs.readFile(process.env.MFGX_TM_EDITOR_ORIGINALS,'utf8')).map(x=>Buffer.from(x,'utf8'));
      assert.equal(expected.length,2);
      await expectedCount.fill('3');
      await backupFile.setInputFiles(process.env.MFGX_TM_ACTUAL_JSON);
      await page.getByText('Tampermonkey File export. Settings, values and permissions will not be restored.',{exact:true}).waitFor();
      assert.equal(await backupRestore.isEnabled(),false);
      assert.equal(await libraryRows.count(),1);
      await expectedCount.fill('2');
      await backupRestore.click();
      await page.getByText('2 restored inactive; 0 already saved. No scripts were installed.',{exact:true}).waitFor();
      for(const source of expected){
        const row=libraryRows.filter({hasText:digest(source)});
        const [saved]=await Promise.all([page.waitForEvent('download'),row.getByRole('button',{name:/^Download copy of /}).click()]);
        assert.deepEqual(await fs.readFile(await saved.path()),source);
        await row.getByRole('button',{name:/^Remove saved copy of /}).click();
        await page.getByRole('dialog',{name:'Remove inactive copy?',exact:true}).getByRole('button',{name:'Remove inactive copy',exact:true}).click();
        await row.waitFor({state:'detached'});
      }
      assert.equal(await libraryRows.count(),1);
      assert.equal(attempts.length,networkBeforeBackup);
      console.log('Workshop direct vendor Tampermonkey JSON: wrong count refused; both originals matched the independently recorded editor bytes.');
    }
    for(const [manager,archive,converted] of [
      ['ScriptCat',process.env.MFGX_SC_DIRECT_BACKUP,process.env.MFGX_SC_CONVERTED_BACKUP],
      ['Violentmonkey',process.env.MFGX_VM_DIRECT_BACKUP,process.env.MFGX_VM_CONVERTED_BACKUP],
      ['Greasemonkey 4',process.env.MFGX_GM_DIRECT_BACKUP,process.env.MFGX_GM_CONVERTED_BACKUP]
    ]){
      if(!archive)continue;
      const source=await fs.readFile(archive);
      const expected=JSON.parse(await fs.readFile(converted,'utf8')).files;
      const selectZip=buffer=>backupFile.setInputFiles({name:'manager-backup.zip',mimeType:'application/zip',buffer});
      const damaged=Buffer.from(source);damaged[4]=0xff;damaged[6]=0x01;
      await selectZip(damaged);
      await page.getByText(/^Unsupported ZIP layout/).waitFor({timeout:3500}).catch(async e=>{console.error(await page.locator('#backup-status').textContent());throw e;});
      assert.equal(await backupRestore.isEnabled(),false);
      await expectedCount.fill(String(expected.length+1));
      await selectZip(source);
      await page.getByText(manager+' local backup. Settings, values and permissions will not be restored.',{exact:true}).waitFor();
      assert.equal(await backupRestore.isEnabled(),false);
      await expectedCount.fill(String(expected.length));
      assert.equal(await backupRestore.isEnabled(),true);
      await backupRestore.click();
      await page.getByText('2 restored inactive; 0 already saved. No scripts were installed.',{exact:true}).waitFor();
      for(const record of expected){
        const row=libraryRows.filter({hasText:record.sha256});
        const [receipt]=await Promise.all([page.waitForEvent('download'),row.getByRole('button',{name:/^Download copy of /}).click()]);
        assert.deepEqual(await fs.readFile(await receipt.path()),Buffer.from(record.base64,'base64'));
        await row.getByRole('button',{name:/^Remove saved copy of /}).click();
        await page.getByRole('dialog',{name:'Remove inactive copy?',exact:true}).getByRole('button',{name:'Remove inactive copy',exact:true}).click();
        await row.waitFor({state:'detached'});
      }
      assert.equal(await libraryRows.count(),1);
      assert.equal(attempts.length,networkBeforeBackup);
      console.log('Workshop direct '+manager+' ZIP: damaged layout and wrong count refused; both original byte streams restored inactive.');
    }
    for(const [manager,backupPath] of [['Violentmonkey',process.env.MFGX_VM_CONVERTED_BACKUP],
      ['ScriptCat',process.env.MFGX_SC_CONVERTED_BACKUP],['Greasemonkey',process.env.MFGX_GM_CONVERTED_BACKUP],
      ['Tampermonkey',process.env.MFGX_TM_CONVERTED_BACKUP]]) {
      if(!backupPath) continue;
      const imported=JSON.parse(await fs.readFile(backupPath,'utf8'));
      assert.equal(imported.files.length,2);
      await uploadBackup(imported);
      await page.getByText('2 verified inactive copies. Review below; nothing has been restored.',{exact:false}).waitFor();
      assert.equal(await libraryRows.count(),1);
      await backupRestore.click();
      await page.getByText('2 restored inactive; 0 already saved. No scripts were installed.',{exact:true}).waitFor();
      for(const record of imported.files) {
        const row=libraryRows.filter({hasText:record.sha256});
        const [download]=await Promise.all([page.waitForEvent('download'),row.getByRole('button',{name:/^Download copy of /}).click()]);
        assert.deepEqual(await fs.readFile(await download.path()),Buffer.from(record.base64,'base64'));
        await row.getByRole('button',{name:/^Remove saved copy of /}).click();
        await page.getByRole('dialog',{name:'Remove inactive copy?',exact:true}).getByRole('button',{name:'Remove inactive copy',exact:true}).click();
        await row.waitFor({state:'detached'});
      }
      assert.equal(await libraryRows.count(),1);
      assert.equal(attempts.length,networkBeforeBackup);
      console.log('Workshop restored converted '+manager+' originals as exact inactive bytes.');
    }
    const otherTab = await context.newPage();
    await otherTab.goto(prefix+'/workshop.html');
    await otherTab.getByRole('heading',{name:'Discover',exact:true}).waitFor();
    await otherTab.evaluate(async id=>{
      const library=await import('/src/workshop/local-library.mjs');
      await library.removeLocalCopy(id);
    },digest(original));
    await keep.click();
    await evidence.getByText('The current saved copy is no longer available. Review again before saving.',{exact:true}).waitFor();
    const savedFiles = await otherTab.evaluate(async ()=>{
      const library=await import('/src/workshop/local-library.mjs');
      return library.listLocalCopies();
    });
    assert.equal(savedFiles.length,0,'stale comparison never saves an unpaired candidate');
    await otherTab.evaluate(async bytes=>{
      const library=await import('/src/workshop/local-library.mjs');
      await library.saveLocalCopy(await library.previewLibraryFile(new Blob([new Uint8Array(bytes)])));
    },[...original]);
    await otherTab.close();
    await page.bringToFront();
    console.log('Workshop paired copy: explicit save, exact old and new bytes, deduplication, and refusal after baseline removal.');
    await selectProposed(original);
    await page.getByText('Proposed header loaded. No script was saved or run.',{exact:true}).waitFor();
    await compareDeclarations.click();
    await evidence.getByText('Files are byte-identical.',{exact:true}).waitFor();
    assert.equal(await keep.count(),0,'no redundant save action for the exact same file');
    const editedHeader = await proposedHeader.inputValue();
    await proposedHeader.fill(editedHeader+'\n');
    await proposedHeader.fill(editedHeader);
    await compareDeclarations.click();
    await page.getByText('No declaration changes found. Script code is not compared.',{exact:true}).waitFor();
    assert.equal(await evidence.count(),0,'manually restored text is not a verified file');
    assert.equal(await page.locator('#local-library-rows li').count(),1);
    assert.equal(await page.evaluate(()=>window.libraryRan),undefined);
    console.log('Workshop file fingerprints distinguish changed same-header bytes, exact copies, and manually edited text.');
    await page.getByRole('button',{name:'Clear comparison',exact:true}).click();
    await page.getByText('Compare script versions',{exact:true}).click();
    console.log('Workshop saved header: exact saved declarations populate comparison without transferring the script body.');
    assert.equal(await page.evaluate(()=>window.libraryRan),undefined);
    await importCopy('too-large.user.js',Buffer.alloc(256*1024+1,65));
    await page.getByText('Choose between 1 byte and 256 KiB.',{exact:true}).waitFor();
    assert.equal(await saveCopy.isEnabled(),false);
    // The other tab removed and re-added these same bytes above. The row
    // still represents the preceding saved entry, not the new record.
    const removeStoredExample=page.getByRole('button',{name:'Remove saved copy of Stored example',exact:true});
    const confirmStoredRemoval=page.getByRole('dialog',{name:'Remove inactive copy?',exact:true}).getByRole('button',{name:'Remove inactive copy',exact:true});
    await removeStoredExample.click();
    await confirmStoredRemoval.click();
    await page.getByText('The saved copy changed or was already removed. Nothing else was changed.',{exact:true}).waitFor();
    const storedBeforeNewReview=await page.evaluate(async id=>{
      const library=await import('/src/workshop/local-library.mjs');
      return [...new Uint8Array(await library.readLocalCopy(id))];
    },digest(original));
    assert.deepEqual(Buffer.from(storedBeforeNewReview),original,'stale removal must leave the recreated copy unchanged');
    await removeStoredExample.click();
    await confirmStoredRemoval.click();
    await page.getByText('Saved copy removed. The original file was not changed.',{exact:true}).waitFor();
    assert.equal(await page.locator('#local-library-rows li').count(),0);
    console.log('Workshop removal review: stale row could not remove the recreated copy; a refreshed review could.');
    assert.deepEqual(await page.evaluate(async()=>{
      const lib=await import('/src/workshop/local-library.mjs');
      const make=async n=>lib.previewLibraryFile(new Blob(['// ==UserScript==\n// @name Copy '+n+'\n// ==/UserScript==\n']));
      const first=await make(0);
      const race=(await Promise.all([lib.saveLocalCopy(first),lib.saveLocalCopy(first)])).sort();
      for(let i=1;i<lib.MAX_COPIES;i++) await lib.saveLocalCopy(await make(i));
      const overflow=await lib.saveLocalCopy(await make(lib.MAX_COPIES));
      await lib.removeLocalCopy(first.entry.id);
      const restoreOverflow=await lib.restoreInactiveBackup([await make(lib.MAX_COPIES+1),await make(lib.MAX_COPIES+2)]);
      const afterRestore=(await lib.listLocalCopies()).map(entry=>entry.name);
      if (afterRestore.some(name=>name==='Copy '+(lib.MAX_COPIES+1)||name==='Copy '+(lib.MAX_COPIES+2))) throw Error('Capacity failure wrote a partial backup');
      await lib.saveLocalCopy(first);
      const saved=await lib.listLocalCopies();
      await Promise.all(saved.map(entry=>lib.removeLocalCopy(entry.id)));
      return {race,overflow,restoreOverflow,total:saved.length,remaining:(await lib.listLocalCopies()).length};
    }),{race:['duplicate','saved'],overflow:'full',restoreOverflow:{full:true},total:120,remaining:0});

    console.log('Workshop inactive library: explicit save, exact-byte duplicate detection, reload, byte-preserving export, bounds, and local removal.');
    const selections=await page.evaluate(async()=>{
      const lib=await import('/src/workshop/local-library.mjs');
      const entries=[];
      for(let n=0;n<25;n++){
        const raw='// ==UserScript==\r\n// @name Paged '+n+'\r\n// ==/UserScript==\r\n// original '+n;
        const snapshot=await lib.previewLibraryFile(new Blob([raw]));
        await lib.saveLocalCopy(snapshot);
        entries.push({id:snapshot.entry.id,raw});
      }
      return entries;
    });
    await page.getByText('My inactive scripts',{exact:true}).click();
    await page.getByText('My inactive scripts',{exact:true}).click();
    await page.getByText('Page 1 of 3 · 25 inactive copies',{exact:true}).waitFor();
    assert.equal(await libraryRows.count(),12);
    const wholeExport=page.getByRole('button',{name:'Download library backup',exact:true});
    const [whole]=await Promise.all([page.waitForEvent('download'),wholeExport.click()]);
    const wholeText=await fs.readFile(await whole.path(),'utf8');
    const wholeBackup=JSON.parse(wholeText);
    assert.equal(wholeBackup.version,2);
    assert.deepEqual(wholeBackup.files,selections.map(row=>({sha256:row.id,base64:Buffer.from(row.raw).toString('base64')}))
      .sort((a,b)=>a.sha256.localeCompare(b.sha256)));
    await page.getByText('Backup saved. No approvals or settings included.',{exact:true}).waitFor();
    console.log('Workshop whole-library backup: all 25 original files saved exactly in one local version 2 archive.');
    const checkbox=libraryRows.locator('[data-backup-copy]').first();
    const firstId=await checkbox.getAttribute('data-backup-copy');
    await checkbox.check();
    await page.getByRole('button',{name:'Next scripts',exact:true}).click();
    await page.getByText('Page 2 of 3 · 25 inactive copies',{exact:true}).waitFor();
    const secondId=await checkbox.getAttribute('data-backup-copy');
    assert.notEqual(secondId,firstId);
    await checkbox.check();
    const selectedExport=page.getByRole('button',{name:'Download selected backup',exact:true});
    const [chosen]=await Promise.all([page.waitForEvent('download'),selectedExport.click()]);
    const chosenBackup=JSON.parse(await fs.readFile(await chosen.path(),'utf8'));
    assert.deepEqual(chosenBackup.files,selections.filter(row=>[firstId,secondId].includes(row.id))
      .map(row=>({sha256:row.id,base64:Buffer.from(row.raw).toString('base64')})).sort((a,b)=>a.sha256.localeCompare(b.sha256)));
    await page.getByText('Backup saved. No approvals or settings included.',{exact:true}).waitFor();
    const localFilter=page.getByRole('searchbox',{name:'Filter saved scripts',exact:true});
    const localOrder=page.getByLabel('Sort saved scripts',{exact:true});
    await localOrder.selectOption('name');
    assert.equal(await libraryRows.locator('strong').first().textContent(),'Paged 0');
    await localFilter.fill('PaGeD 24');
    await page.getByText('1 of 25 inactive copies match.',{exact:true}).waitFor();
    assert.deepEqual(await libraryRows.locator('strong').allTextContents(),['Paged 24']);
    assert.equal(await page.locator('#backup-selection-status').textContent(),'2 selected for this backup (up to 12).');
    await localFilter.fill(firstId.slice(0,16));
    assert.equal(await libraryRows.locator('input:checked').count(),1);
    await localFilter.fill('nothing matches');
    await page.getByText('No saved scripts match this filter.',{exact:true}).waitFor();
    assert.equal(await libraryRows.count(),0);
    await localFilter.clear();
    await localOrder.selectOption('recent');
    await page.getByRole('button',{name:'Next scripts',exact:true}).click();
    console.log('Workshop library views: local metadata filter, numeric name ordering, and selections preserved even while hidden.');
    await page.evaluate(async id=>{const lib=await import('/src/workshop/local-library.mjs');await lib.removeLocalCopy(id);},secondId);
    let staleDownloads=0;
    const countStale=()=>staleDownloads++;
    page.on('download',countStale);
    await selectedExport.click();
    await page.getByText('A selected original is missing. Refresh the library and try again. Nothing was downloaded.',{exact:true}).waitFor();
    page.off('download',countStale);
    assert.equal(staleDownloads,0);
    await page.getByRole('button',{name:'Previous scripts',exact:true}).click();
    await page.getByText('Page 1 of 2 · 24 inactive copies',{exact:true}).waitFor();
    assert.equal(await libraryRows.locator('[data-backup-copy]:checked').count(),1);
    await page.getByRole('button',{name:'Clear backup selection',exact:true}).click();
    assert.equal(await wholeExport.isEnabled(),true);
    await page.evaluate(async()=>{
      const lib=await import('/src/workshop/local-library.mjs');
      await Promise.all((await lib.listLocalCopies()).map(row=>lib.removeLocalCopy(row.id)));
    });
    await page.getByText('My inactive scripts',{exact:true}).click();
    await page.getByText('My inactive scripts',{exact:true}).click();
    await page.getByText('No inactive copies saved.',{exact:true}).waitFor();
    console.log('Workshop library scale: 120 bounded originals, atomic capacity refusal, 12 visible rows, exact cross-page selected export and stale-selection refusal.');
    const largeFiles=Array.from({length:12},(_,n)=>{
      const header=Buffer.from('// ==UserScript==\n// @name Backup copy '+n+'\n// ==/UserScript==\n// ');
      const bytes=Buffer.concat([header,Buffer.alloc(256*1024-header.length,97+n)]);
      return {sha256:digest(bytes),base64:bytes.toString('base64')};
    });
    const maximumBackup={format:'mediaforge-inactive-library',version:1,files:largeFiles};
    await page.evaluate(()=>{
      const Native=window.Worker;
      window.backupLifecycle={started:0,terminated:0};
      window.Worker=class extends Native {
        constructor(url,options) {
          super(url,options);
          if(String(url).endsWith('/backup-preview-worker.mjs'))this.backupAttempt=++window.backupLifecycle.started;
        }
        postMessage(...args) {
          // Hold the first two deliveries in this isolated fixture so keyboard
          // cancellation and replacement deterministically win the race.
          if(this.backupAttempt&&(args[0]==='export'||args[0]?.kind==='export')&&window.holdBackupExport)return;
          if(this.backupAttempt!==1 && this.backupAttempt!==2)return super.postMessage(...args);
        }
        terminate(){
          if(this.backupAttempt)window.backupLifecycle.terminated++;
          return super.terminate();
        }
      };
    });
    const cancelBackup=page.getByRole('button',{name:'Cancel backup review',exact:true});
    await uploadBackup(maximumBackup);
    await cancelBackup.waitFor();
    await cancelBackup.focus();
    await page.keyboard.press('Enter');
    await page.getByText('Backup review canceled. No copies were restored.',{exact:true}).waitFor();
    assert.equal(await backupRestore.isEnabled(),false);
    await uploadBackup(maximumBackup);
    await cancelBackup.waitFor();
    assert.equal(await backupFile.inputValue(),'','the same file must be selectable while a preview is still pending');
    await page.getByRole('searchbox',{name:'Search the local catalog'}).fill('hoothin');
    await uploadBackup(maximumBackup);
    await page.getByText('12 verified inactive copies. Review below; nothing has been restored.',{exact:false}).waitFor().catch(async error=>{
      console.error(JSON.stringify({backupStatus:await page.locator('#backup-status').textContent(),
        pickerEmpty:(await backupFile.inputValue())==='',lifecycle:await page.evaluate(()=>window.backupLifecycle)}));
      throw error;
    });
    assert.deepEqual(await page.evaluate(()=>window.backupLifecycle),{started:3,terminated:3});
    assert.equal(await libraryRows.count(),0);
    await backupRestore.click();
    await page.getByText('12 restored inactive; 0 already saved. No scripts were installed.',{exact:true}).waitFor();
let emittedBackupFiles=0;
    page.on('download',()=>{
      emittedBackupFiles++;
    });
    const exportBackup=page.getByRole('button',{name:'Download library backup',exact:true});
    await page.evaluate(()=>{window.holdBackupExport=true;});
    await exportBackup.click();
    const cancelExport=page.getByRole('button',{name:'Cancel backup preparation',exact:true});
    await cancelExport.waitFor();
    await cancelExport.focus();
    await page.keyboard.press('Enter');
    await page.getByText('Backup preparation canceled. Nothing was downloaded.',{exact:true}).waitFor();
    assert.equal(emittedBackupFiles,0);
    assert.equal(await libraryRows.count(),12);
    await page.evaluate(()=>{window.holdBackupExport=false;});
    const [maxBackupDownload]=await Promise.all([page.waitForEvent('download'),exportBackup.click()]);
    const maxBackupExport=JSON.parse(await fs.readFile(await maxBackupDownload.path(),'utf8'));
    const sortFiles=files=>files.sort((a,b)=>a.sha256.localeCompare(b.sha256));
    assert.equal(maxBackupExport.format,'mediaforge-inactive-library');
    assert.equal(maxBackupExport.version,1);
    assert.deepEqual(sortFiles(maxBackupExport.files),sortFiles([...largeFiles]));
    console.log('Workshop backup export worker: cancel produces no file; full retry writes 12 original files byte for byte.');
    if(process.env.MFGX_BACKUP_BENCH==='1'){
      const measurements=await page.evaluate(async()=>{
        const {exportInactiveBackup}=await import('/src/workshop/local-library.mjs');
        const direct=async()=>new TextEncoder().encode(await exportInactiveBackup());
        const workerRun=()=>new Promise((resolve,reject)=>{
          const worker=new Worker('/src/workshop/backup-preview-worker.mjs',{type:'module'});
          worker.addEventListener('error',event=>{worker.terminate();reject(Error(event.message));},{once:true});
          worker.addEventListener('message',event=>{
            worker.terminate();
            if(event.data.ok)resolve(event.data.bytes);
            else reject(Error(event.data.message));
          },{once:true});
          worker.postMessage('export');
        });
        const fingerprint=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).join(',');
        const expected=await fingerprint(await direct());
        const results={main:[],worker:[]};
        for(let i=0;i<8;i++)for(const kind of(i%2===0?['main','worker']:['worker','main'])){
          let gap=0,last=performance.now();
          const timer=setInterval(()=>{const now=performance.now();gap=Math.max(gap,now-last);last=now;},4);
          try {
            const start=performance.now();
            const bytes=await (kind==='main'?direct():workerRun());
            const elapsed=performance.now()-start;
            await new Promise(resolve=>setTimeout(resolve,12));
            if(i)results[kind].push({elapsed,gap});
            if(await fingerprint(bytes)!==expected)throw Error('Backup export result drift');
          } finally {clearInterval(timer);}
        }
        const median=(rows,key)=>rows.map(row=>row[key]).sort((a,b)=>a-b)[3];
        return Object.fromEntries(Object.entries(results).map(([kind,rows])=>[kind,{
          elapsed:median(rows,'elapsed'),largestTimerGap:median(rows,'gap')
        }]));
      });
      console.log('Workshop backup export benchmark (7 interleaved runs, median milliseconds): '+JSON.stringify(measurements));
    }


    const readback=await page.evaluate(async()=>{
      const lib=await import('/src/workshop/local-library.mjs');
      const entries=await lib.listLocalCopies();
      const digests=[];
      for(const entry of entries) {
        digests.push((await lib.fingerprintLocalBytes(await lib.readLocalCopy(entry.id))).id);
        await lib.removeLocalCopy(entry.id);
      }
      return digests.sort();
    });
    assert.deepEqual(readback,largeFiles.map(f=>f.sha256).sort());
    await page.getByRole('searchbox',{name:'Search the local catalog'}).clear();
    const performancePanel=page.getByText('Workshop performance',{exact:true});
    await performancePanel.click();
    await page.locator('#operation-timing-rows').getByText(/in the backup worker/).first().waitFor();
    await performancePanel.click();
    console.log('Workshop backup worker: keyboard cancellation, replacement, full 12-file exact restore, and live input while reviewing.');
    if(process.env.MFGX_BACKUP_BENCH==='1'){
      const result=await page.evaluate(async model=>{
        const file=new File([JSON.stringify(model)],'maximum.json',{type:'application/json'});
        const direct=(await import('/src/workshop/local-library.mjs')).previewInactiveBackup;
        const workerRun=()=>new Promise((resolve,reject)=>{
          const worker=new Worker('/src/workshop/backup-preview-worker.mjs',{type:'module'});
          worker.addEventListener('error',event=>{worker.terminate();reject(Error(event.message));},{once:true});
          worker.addEventListener('message',event=>{
            worker.terminate();
            if(event.data.ok)resolve(event.data.copies);
            else reject(Error(event.data.message));
          },{once:true});
          worker.postMessage(file);
        });
        const measurements={main:[],worker:[]};
        for(let i=0;i<8;i++) {
          for(const kind of (i%2===0?['main','worker']:['worker','main'])) {
            let delay=0, interval;
            try {
              let last=performance.now();
              interval=setInterval(()=>{const now=performance.now();delay=Math.max(delay,now-last);last=now;},4);
              const start=performance.now();
              const copies=kind==='main'?(await direct(file)).copies:await workerRun();
              const elapsed=performance.now()-start;
              if(copies.length!==model.files.length || copies.some(({entry,bytes},index)=>
                 entry.id!==model.files[index].sha256 || bytes.byteLength!==256*1024))throw Error('Unequal results');
              await new Promise(resolve=>setTimeout(resolve,12));
              if(i)measurements[kind].push({elapsed,delay});
            } finally {clearInterval(interval);}
          }
        }
        const median=(values,key)=>values.map(row=>row[key]).sort((a,b)=>a-b)[3];
        return Object.fromEntries(Object.entries(measurements).map(([key,values])=>[key,{
          elapsed:median(values,'elapsed'),largestTimerGap:median(values,'delay')
        }]));
      },maximumBackup);
      console.log('Workshop backup benchmark (7 interleaved runs, median milliseconds): '+JSON.stringify(result));
    }



    await page.getByText('Compare script versions',{exact:true}).click();
    const current=page.getByLabel('Current metadata',{exact:true});
    const proposed=page.getByLabel('Proposed metadata',{exact:true});
    const literal='<img src=https://example.invalid/untrusted onerror=window.workshopCompareRan=true>';
    const compareBody='\nwindow.workshopCompareRan=true;';
    await current.fill('// ==UserScript==\n// @name Example\n// @match https://example.invalid/limited/*\n// @exclude https://example.invalid/limited/private\n// ==/UserScript=='+compareBody);
    await proposed.fill('// ==UserScript==\n// @name Example\n// @match https://example.invalid/*\n// @grant GM_download\n// @example '+literal+'\n// ==/UserScript=='+compareBody);
    await page.getByRole('button',{name:'Compare declarations',exact:true}).click();
    await page.getByText('4 changed directives. 4 to review first.',{exact:true}).waitFor();
    await page.getByText(literal,{exact:true}).waitFor();
    assert.equal(await page.locator('#compare-result img').count(),0);
    assert.equal(await page.evaluate(()=>window.workshopCompareRan),undefined);
    assert.equal(await page.locator(':focus').getAttribute('id'),'compare-status');
    await proposed.fill('invalid');
    assert.equal(await page.locator('#compare-result li').count(),0);
    await page.getByRole('button',{name:'Compare declarations',exact:true}).click();
    await page.getByText(/^Proposed header: No userscript metadata/).waitFor();
    assert.equal(await page.locator(':focus').getAttribute('id'),'proposed-script');
    await proposed.fill(await current.inputValue());
    await page.getByRole('button',{name:'Compare declarations',exact:true}).click();
    await page.getByText('No declaration changes found. Script code is not compared.',{exact:true}).waitFor();
    const common='\n// @match https://example.invalid/shared/*\n// @require https://example.invalid/private-fixture';
    const sourceHeader=name=>'// ==UserScript==\n// @name '+name+common+'\n// ==/UserScript==';
    await current.fill(sourceHeader('One'));
    await proposed.fill(sourceHeader('Two'));
    await page.getByRole('button',{name:'Compare declarations',exact:true}).click();
    await page.getByText('Different scripts share exact declarations',{exact:true}).waitFor();
    const sharedReport=page.locator('#compare-result');
    assert.match(await sharedReport.textContent(),/1 shared @match.*1 shared @require/);
    assert.doesNotMatch(await sharedReport.textContent(),/private-fixture/);
    await proposed.fill(sourceHeader('One'));
    assert.equal(await page.getByText('Different scripts share exact declarations').count(),0);
    console.log('Workshop exact cross-script declarations: matching text counted, exclusions and runtime effects not inferred; editing clears the review.');
    const localScope=page.getByLabel('Optional page URL for a local scope preview',{exact:true});
    const makeScope=(name,lines)=>'// ==UserScript==\n// @name '+name+'\n'+lines.map(s=>'// '+s).join('\n')+'\n// ==/UserScript==';
    await page.getByLabel('Current metadata',{exact:true}).fill(makeScope('Scope current',['@match https://*.example.invalid/*']));
    await page.getByLabel('Proposed metadata',{exact:true}).fill(makeScope('Scope proposed',
      ['@match https://review.example.invalid/*','@exclude-match https://review.example.invalid/private/*']));
    const compareScope=page.getByRole('button',{name:'Compare declarations',exact:true});
    await localScope.fill('https://review.example.invalid/private/article');
    await compareScope.click();
    await page.getByText('Current: Matches the declared page pattern.',{exact:true}).waitFor();
    await page.getByText('Proposed: Excluded by a declared pattern.',{exact:true}).waitFor();
    await localScope.fill('https://review.example.invalid/docs/page');
    assert.equal(await page.getByText('Proposed: Excluded by a declared pattern.',{exact:true}).count(),0);
    await compareScope.click();
    await page.getByText('Both declarations cover this page. This does not establish a runtime conflict.',{exact:true}).waitFor();
    await localScope.fill('https://review.example.invalid/?token=private-fixture');
    await compareScope.click();
    await page.getByText('Use a plain HTTP(S) page URL without a port, query, fragment or credentials.',{exact:true}).waitFor();
    assert.doesNotMatch(await page.locator('#compare-result').textContent(),/review\.example\.invalid\/\?token/);
    assert.deepEqual(attempts,[],'local scope check must never navigate or send the pasted URL');
    await localScope.fill('');
    console.log('Workshop local page scope: supported wildcard and exclusion evidence, private query refused, no network.');
    await page.getByLabel('Current metadata',{exact:true}).fill(makeScope('First header',
      ['@require https://dependencies.example.invalid/lib.js#sha256=before']));
    await page.getByLabel('Proposed metadata',{exact:true}).fill(makeScope('Second header',
      ['@require https://dependencies.example.invalid/lib.js#sha256=after']));
    await compareScope.click();
    const deps=page.locator('#compare-result .compare-file-evidence').filter({hasText:'Shared dependency addresses use different fragments'});
    await deps.getByText('Current @require 1 / Proposed @require 1',{exact:true}).waitFor();
    assert.doesNotMatch(await deps.textContent(),/https:|sha256=/);
    assert.deepEqual(attempts,[],'dependency comparison never fetches declarations');
    console.log('Workshop shared dependency review: exact address with differing fragments flagged without fetching or echoing the address.');
    const depUrl='https://dependencies.example.invalid/private-pin.js?token=fixture';
    const beforePin=Buffer.alloc(32,171),afterPin=Buffer.alloc(32,197);
    const dependency=(url,pin='')=>'@require '+url+(pin?'#'+pin:'');
    const dependencyEarlier=[dependency(depUrl,'sha256='+beforePin.toString('hex')),
      dependency(depUrl+'&item=2','sha256='+beforePin.toString('hex')),dependency(depUrl+'&item=3','sha256='+beforePin.toString('hex'))];
    const dependencyLater=[dependency(depUrl,'sha256-'+beforePin.toString('base64')),
      dependency(depUrl+'&item=2','sha256-'+afterPin.toString('base64')),dependency(depUrl+'&item=3')];
    await current.fill(makeScope('Current pin fixture',dependencyEarlier));
    await proposed.fill(makeScope('Proposed pin fixture',dependencyLater));
    await compareScope.click();
    const pairRows=deps.locator('li');
    await pairRows.nth(0).getByText('Same declared SHA-256 checksum, written differently.',{exact:true}).waitFor();
    await pairRows.nth(1).getByText('Different declared SHA-256 checksums. One file cannot match both.',{exact:true}).waitFor();
    await pairRows.nth(2).getByText('Proposed declaration has no integrity fragment.',{exact:true}).waitFor();
    assert.equal(await pairRows.count(),3);
    assert.doesNotMatch(await deps.textContent(),/private-pin|token=|sha256[=-]|ababab/);
    assert.deepEqual(attempts,[],'a checksum declaration comparison must not fetch or execute the dependency');
    console.log('Workshop checksum comparison: exact hex and Base64 equivalence, distinct pins and a missing fragment shown without fetching or echoing details.');
    await current.fill(makeScope('Same script update fixture',['@namespace local-fixture','@version 1',...dependencyEarlier]));
    await proposed.fill(makeScope('Same script update fixture',['@namespace local-fixture','@version 2',...dependencyLater]));
    await compareScope.click();
    await pairRows.nth(0).getByText('Same declared SHA-256 checksum, written differently.',{exact:true}).waitFor();
    await pairRows.nth(1).getByText('Different declared SHA-256 checksums. One file cannot match both.',{exact:true}).waitFor();
    await pairRows.nth(2).getByText('Proposed declaration has no integrity fragment.',{exact:true}).waitFor();
    assert.equal(await pairRows.count(),3);
    assert.equal(await page.getByText('The name or namespace changed. Check that this is the intended script.',{exact:true}).count(),0);
    assert.doesNotMatch(await deps.textContent(),/private-pin|token=|sha256[=-]|ababab/);
    assert.deepEqual(attempts,[],'same-script update inspection must not fetch or execute a dependency');
    await page.getByRole('button',{name:'Clear comparison',exact:true}).click();
    assert.equal(await current.inputValue(),'');
    assert.equal(await proposed.inputValue(),'');
    await page.setViewportSize({width:320,height:650});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.setViewportSize({width:1120,height:840});

    await page.locator('#selection-search > summary').click();
    await page.getByText('Preview a SearchJumper collection',{exact:true}).click();
    const presetJSON=page.getByLabel('Search preset JSON');
    const sample=[{type:'Fixture',sites:[
      {name:'Exact search',url:'https://chosen-search.invalid/?q=%s',icon:'https://never-request.invalid/icon.png'},
      {name:'Static bookmark',url:'https://never-request.invalid/help'},
      {name:'Private header',url:'https://chosen-search.invalid/?q=%s',headers:{authorization:'private-header-fixture'}},
      {name:'Form action',url:'https://never-request.invalid/#p{input=%s}'},
      {name:'Broken',url:null},
      ...Array.from({length:24},(_,i)=>({name:'Bookmark '+i,url:'https://never-request.invalid/'+i})),
    ]}];
    const inputPresets=buffer=>presetJSON.setInputFiles({name:'engines.json',mimeType:'application/json',buffer});
    await inputPresets(Buffer.from(JSON.stringify(sample)));
    const presetScope=page.locator('#preset-preview');
    const presetReview=presetScope.getByRole('button',{name:'Preview collection'});
    assert.equal(await presetScope.getByText('Exact search').count(),0);
    const previewStarted=attempts.length;
    await page.evaluate(()=>{
      const NativeWorker=window.Worker;
      window.presetTerminations=0;
      window.Worker=class extends NativeWorker {
        constructor(url,options){
          super(url,options);
          this.stalled=String(url).endsWith('/search-preset-preview-worker.mjs');
          if(this.stalled)window.Worker=NativeWorker;
        }
        postMessage(...args){if(!this.stalled)return super.postMessage(...args);}
        terminate(){if(this.stalled)window.presetTerminations++;return super.terminate();}
      };
    });
    await presetReview.click();
    const stopPreset=presetScope.getByRole('button',{name:'Cancel collection preview',exact:true});
    await stopPreset.waitFor();
    assert.equal(await stopPreset.evaluate(node=>document.activeElement===node),true);
    assert.equal(await presetReview.isEnabled(),false);
    await page.keyboard.press('Enter');
    await presetScope.getByText('Collection preview canceled. You can retry the same file.').waitFor();
    assert.equal(await presetReview.evaluate(node=>document.activeElement===node),true);
    assert.equal(await page.evaluate(()=>window.presetTerminations),1);
    assert.equal(await presetScope.locator('#preset-rows li').count(),0);
    assert.equal(attempts.length,previewStarted);
    await presetReview.click();
    await presetScope.getByText(/Keyword shape: 1.*Bookmark shape: 25.*Advanced \/ unsupported: 2.*Invalid: 1/).waitFor();
    console.log('Workshop SearchJumper cancellation: stalled worker terminated once, no partial results, and the same file retried.');
    assert.equal(await presetScope.locator('#preset-rows li').count(),24);
    await presetScope.getByText('Exact search',{exact:true}).hover();
    assert.equal(await presetScope.locator('a[href], img').count(),0);
    assert.equal(await presetScope.getByText(/private-header-fixture/).count(),0);
    await presetScope.getByRole('button',{name:'Next presets'}).click();
    assert.equal(await presetScope.locator('#preset-rows li').count(),5);
    assert.equal(attempts.length,previewStarted);
    await inputPresets(Buffer.from('['));
    assert.equal(await presetScope.locator('#preset-results').isVisible(),false);
    await presetReview.click();
    await presetScope.getByText('This file is not valid UTF-8 JSON.').waitFor();
    if(process.env.MFGX_PRESET_FIXTURE_DIR){
      for(const [name,wanted] of [
        ['ai', 'Keyword shape: 6 · Bookmark shape: 76 · Advanced / unsupported: 5 · Invalid: 2'],
        ['image','Keyword shape: 36 · Bookmark shape: 5 · Advanced / unsupported: 39 · Invalid: 5'],
        ['misc','Keyword shape: 24 · Bookmark shape: 848 · Advanced / unsupported: 193 · Invalid: 2'],
      ]){
        await inputPresets(await fs.readFile(path.join(process.env.MFGX_PRESET_FIXTURE_DIR,name+'.json')));
        await presetReview.click();
        await presetScope.getByText(wanted,{exact:true}).waitFor();
        assert.equal(await presetScope.locator('#preset-rows li').count(),24);
        assert.equal(await presetScope.locator('a[href], img').count(),0);
      }
      assert.equal(attempts.length,previewStarted);
      console.log('Workshop SearchJumper exact pinned source: parsed 1,241 entries across three English bundles without contacting any destination.');
    }
    await page.locator('#selection-search > summary').click();
    console.log('Workshop SearchJumper preview: local shape categories, paginated details, hidden headers, no links or requests.');

    await page.getByText('Review a Pagetual rule collection',{exact:true}).click();
    const basic = {name:'Rule',url:'^https://example.invalid/',pageElement:'main article',nextLink:'a[rel=next]'};
    const collection = Array.from({length:29},(_,i)=>({...basic,name:'Rule '+i}));
    collection[0].pageInit='synthetic-hook-text-not-for-display';
    collection[1].history=true;
    const choose = buffer => page.getByLabel('Rule collection JSON',{exact:true}).setInputFiles({name:'rules.json',mimeType:'application/json',buffer});
    await choose(Buffer.from(JSON.stringify(collection)));
    await page.getByRole('button',{name:'Review rules',exact:true}).click();
    await page.getByText('Data shape only: 27 · Declares script hooks: 1 · Needs review: 1 · Invalid shape: 0',{exact:true}).waitFor();
    assert.equal(await page.locator('#rule-rows li').count(),24);
    await page.getByRole('button',{name:'Next',exact:true}).click();
    assert.equal(await page.locator('#rule-rows li').count(),5);
    await page.getByLabel('Show',{exact:true}).selectOption('original');
    await page.getByText('Rule 0 — Declares script hooks: pageInit',{exact:true}).waitFor();
    assert.equal(await page.getByText('synthetic-hook-text-not-for-display',{exact:true}).count(),0);
    await choose(Buffer.from('['));
    assert.equal(await page.locator('#rule-results').isVisible(),false);
    await page.getByRole('button',{name:'Review rules',exact:true}).click();
    await page.getByText('This file is not valid JSON.',{exact:true}).waitFor();
    await choose(Buffer.from([0x5b,0x22,0xff,0x22,0x5d]));
    const reviewRules=page.getByRole('button',{name:'Review rules',exact:true});
    const cancelReview=page.getByRole('button',{name:'Cancel review',exact:true});
    await reviewRules.click();
    await page.getByText('This file is not valid JSON.',{exact:true}).waitFor();
    // Hold a single owned worker before posting the reviewed File; the test
    // must never depend on beating its scheduler with a second browser click.
    await page.evaluate(()=>{
      const NativeWorker=window.Worker;
      window.Worker=class extends NativeWorker {
        constructor(url,options){
          super(url,options);
          window.Worker=NativeWorker;
        }
        postMessage(file){
          if (!(file instanceof File) || file.name!=='rules.json') throw Error('Expected local File handle');
          window.__workshopTestPending=true;
        }
        terminate(){
          window.__workshopTestTerminated=true;
          super.terminate();
        }
      };
    });
    await choose(Buffer.from(JSON.stringify(collection)));
    await reviewRules.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>window.__workshopTestPending);
    assert.ok(await reviewRules.isDisabled());
    assert.ok(await cancelReview.evaluate(node=>node===document.activeElement));
    await page.keyboard.press('Enter');
    await page.getByText('Review canceled. You can retry the same file.',{exact:true}).waitFor();
    assert.ok(await page.evaluate(()=>window.__workshopTestTerminated));
    assert.ok(await reviewRules.evaluate(node=>node===document.activeElement));
    assert.equal(await page.locator('#rule-results').isVisible(),false);
    assert.equal(await cancelReview.count(),0);
    await page.keyboard.press('Enter');
    await page.getByText(/Data shape only: 27/).waitFor();
    assert.equal(await page.locator('#rule-rows li').count(),24);
    console.log('Workshop rule review: UTF-8 rejection, keyboard cancellation terminates the worker, same-file retry, and File-based off-thread review.');
    if (process.env.MFGX_PAGETUAL_RULES_FIXTURE) {
      const thirdParty = await fs.readFile(process.env.MFGX_PAGETUAL_RULES_FIXTURE);
      await choose(thirdParty);
      await page.getByRole('button',{name:'Review rules',exact:true}).click();
      await page.getByText(/Declares script hooks: 181/).waitFor();
      assert.equal(await page.locator('#rule-rows li').count(),24);
      await page.getByRole('button',{name:'Next',exact:true}).click();
      await page.getByText('25\u201348 of 682',{exact:true}).waitFor();
      await page.getByLabel('Show',{exact:true}).selectOption('candidate');
      await page.getByText(/Data shape only: 24/).waitFor();
    }
    await page.getByText('Workshop performance',{exact:true}).click();
    const timing=page.locator('#operation-timing-rows');
    await timing.getByText('Review Pagetual rules',{exact:true}).first().waitFor();
    assert.ok(await timing.getByText(/in the rule worker/).count()>0);
    assert.ok(await timing.getByText(/elapsed/).count()>0);
    assert.ok(await timing.getByText('Compare declarations',{exact:true}).count()>0);
    assert.equal(await timing.getByText(/fixture|never-load|example\.invalid/).count(),0);
    const saveTimings=page.getByRole('button',{name:'Save timings as JSON',exact:true});
    await page.evaluate(()=>{
      const previous=chrome.downloads.download;
      window.restoreTimingSave=()=>{chrome.downloads.download=previous;delete window.restoreTimingSave;};
      chrome.downloads.download=async()=>{throw Error('Timing report save denied. You can retry.');};
    });
    await saveTimings.click();
    await page.getByText('Timing report save denied. You can retry.',{exact:true}).waitFor();
    assert.ok(await timing.locator('li').count()>0);
    await page.evaluate(()=>window.restoreTimingSave());
    const beforeTimingIds=await page.evaluate(async()=> (await chrome.downloads.search({})).map(row=>row.id));
    await saveTimings.focus();await page.keyboard.press('Enter');
    await page.getByText('Timing report saved. It includes only Workshop operation measurements.',{exact:true}).waitFor();
    const timingDir=path.join(owner,'playwright-downloads');
    // Playwright may assign its own disk filename, so cross-check the completed
    // browser-reported file by parsing only bounded JSON in the fixture folder.
    const completedTiming=await page.evaluate(async before=>(await chrome.downloads.search({state:'complete'}))
      .filter(row=>!before.includes(row.id)),beforeTimingIds);
    assert.equal(completedTiming.length,1);
    assert.ok(completedTiming[0].fileSize>0&&completedTiming[0].fileSize<4096);
    const reportCandidates=[];
    for(const file of await fs.readdir(timingDir,{withFileTypes:true})){
      if(!file.isFile())continue;
      const full=path.join(timingDir,file.name);
      if((await fs.stat(full)).size!==completedTiming[0].fileSize)continue;
      try {reportCandidates.push(JSON.parse(await fs.readFile(full,'utf8')));} catch {}
    }
    const [report]=reportCandidates.filter(value=>value?.format==='mediaforge-workshop-operation-timings');
    assert.deepEqual(Object.keys(report),['format','version','scope','samples']);
    assert.equal(report.scope,'this-tab-workshop-operations');
    assert.equal(report.samples.length,await timing.locator('li').count());
    assert.ok(report.samples.some(row=>row.kind==='rules'&&row.workerMs>=0));
    assert.ok(report.samples.every(row=>Object.keys(row).join(',')==='kind,outcome,elapsedMs,workerMs'));
    assert.doesNotMatch(JSON.stringify(report),/example\.invalid|never-load|fixture/);
    console.log('Workshop timing receipt: real local JSON save, retry after denial, no URLs or scripts.');
    await page.getByRole('button',{name:'Clear timings',exact:true}).click();
    assert.equal(await timing.locator('li').count(),0);
    await page.getByText('No Workshop operations recorded in this tab.',{exact:true}).waitFor();
    console.log('Workshop measured only direct local operations, separated rule-worker processing from elapsed time, and cleared ephemeral timings.');

    assert.deepEqual(attempts, [], 'Opening, browsing and inspecting must not start external requests');
    console.log('Workshop packaged Chromium: sidebar entry, keyboard view, narrow/desktop layout, exact metadata, off-thread Pagetual rule review, no execution, external network or implicit source persistence.');

    const catalogRequests=[];
    let finishObsolete;
    const obsolete=new Promise(resolve=>{finishObsolete=resolve;});
    let staleRequested;
    const waitStale=new Promise(resolve=>{staleRequested=resolve;});
    await context.route('https://api.greasyfork.org/en/scripts.json?*',async route=>{
      const req=route.request(), url=new URL(req.url()); const q=url.searchParams.get('q');
      assert.equal(req.method(),'GET');
      assert.deepEqual([...url.searchParams.keys()],['q']);
      assert.equal(req.headers().cookie,undefined);
      assert.equal(req.headers().referer,undefined);
      catalogRequests.push(q);
      if((q==='image viewer'||q==='Picviewer CE')&&process.env.MFGX_CATALOG_LIVE==='1')return route.continue();
      if(q==='privacy browser'&&process.env.MFGX_PAIRED_CATALOG_LIVE==='1')return route.continue();
      if(q==='Picviewer CE')return route.fulfill({json:[{id:24204,name:'Picviewer CE+',url:'https://greasyfork.org/scripts/24204-picviewer-ce'}]});
      if(q==='waiting query') {staleRequested();await obsolete;}
      if(q==='no matching probe')return route.fulfill({json:[]});
      if(q==='rate limit probe')return route.fulfill({status:429,body:'wait'});
      if(q==='YouTube'||q==='both rate limit')return route.fulfill({json:[{id:6345,name:'ScriptCat fixture'},{id:6345,name:'Duplicate provider row'}]});
      await route.fulfill({json:[{id:45,name:q==='waiting query'?'Obsolete result':'<img src=https://never-load.invalid/test> Fixture',
        description:'Literal public text',version:'1.2',users:[{name:'Fixture author'}],
        url:'https://never-load.invalid/listing',code_url:'https://never-load.invalid/code'},
        {id:45,name:'Duplicate fixture'},{id:'evil',name:'Invalid identity'}]}).catch(()=>{});
    });
    await page.getByText('Search public scripts',{exact:true}).click();
    const remote=page.locator('#catalog-remote');
    const query=remote.getByLabel('Greasy Fork search words');
    const searchRemote=remote.getByRole('button',{name:'Search Greasy Fork',exact:true});
    await query.fill('waiting query');
    assert.deepEqual(catalogRequests,[]);
    await searchRemote.click();
    await Promise.race([waitStale,new Promise((_,reject)=>setTimeout(()=>reject(Error('No catalog request reached the fixture.')),8000))]);
    await remote.getByRole('button',{name:'Cancel catalog search',exact:true}).click();
    await remote.getByText(/^Stopped waiting/).waitFor();
    finishObsolete();
    await query.fill('画像 & viewer #2');
    await searchRemote.click();
    await remote.getByText('1 public listing for “画像 & viewer #2”. Review before installing any script.',{exact:true}).waitFor();
    assert.equal(await remote.locator('ol li').count(),1);
    assert.equal(await remote.locator('ol img').count(),0);
    assert.equal(await remote.getByText('Obsolete result').count(),0);
    const review=remote.getByRole('link',{name:'Review listing on Greasy Fork'});
    assert.equal(await review.getAttribute('href'),'https://greasyfork.org/en/scripts/45');
    assert.equal(await review.getAttribute('rel'),'noopener noreferrer');
    assert.deepEqual(catalogRequests,['waiting query','画像 & viewer #2']);
    await query.fill('no matching probe');await searchRemote.click();
    await remote.getByText(/^No public listings matched/).waitFor();
    await query.fill('rate limit probe');await searchRemote.click();
    await remote.getByText(/^Greasy Fork is limiting searches/).waitFor();
    assert.equal(await page.locator('.catalog .listing').count(),7,'local catalog stays available');
    assert.deepEqual(attempts,[],'an explicit JSON search must not contact an unknown host or fetch script code');
    console.log('Workshop Greasy Fork catalog: only explicit public JSON search, local catalog uninterrupted, cancellation and attribution verified.');
    if(process.env.MFGX_CATALOG_LIVE==='1'){
      await query.fill('image viewer');await searchRemote.click();
      await remote.getByRole('link',{name:'Review listing on Greasy Fork'}).first().waitFor();
      assert.ok(await remote.locator('ol li').count()>0);
      console.log('Workshop live Greasy Fork catalog returned public listings for image viewer through its official API.');
    }

    await page.getByText('Compare two local script files',{exact:true}).click();
    const diff=page.locator('#source-diff');
    const oldFile=diff.getByLabel('Current script file');
    const newFile=diff.getByLabel('Proposed script file');
    const compareSource=diff.getByRole('button',{name:'Compare local files',exact:true});
    const cancelSource=diff.getByRole('button',{name:'Cancel source comparison',exact:true});
    const rawFixture='<img src=https://never-load.invalid/none><script>window.workshopDiffExecuted=true</script>';
    const input=(name,text)=>({name,mimeType:'text/javascript',buffer:Buffer.from(text)});
    const header='// ==UserScript==\r\n// @name Diff fixture\r\n// ==/UserScript==\r\n';
    await oldFile.setInputFiles(input('before.user.js',header+'const old=1;\nkeep\n'));
    await newFile.setInputFiles(input('after.user.js',header+rawFixture+'\nkeep\n'));
    assert.equal(await diff.locator('li').count(),0);
    await compareSource.click();
    await diff.getByText('1 added line, 1 removed line.',{exact:true}).waitFor();
    assert.deepEqual(await diff.locator('pre').allTextContents(),['const old=1;',rawFixture]);
    assert.equal(await diff.locator('img,script').count(),0);
    assert.equal(await page.evaluate(()=>window.workshopDiffExecuted),undefined);
    assert.deepEqual(attempts,[],'reading local files cannot connect to any website');
    // A user cancellation on the same dispatched activation stack beats worker replies.
    await diff.evaluate(root=>{
      root.querySelector('#source-diff-form').requestSubmit();
      root.querySelector('#source-diff-cancel').click();
    });
    await diff.getByText('Comparison canceled. No files were saved.',{exact:true}).waitFor();
    assert.equal(await cancelSource.isVisible(),false);
    assert.equal(await diff.locator('li').count(),0);
    await page.evaluate(()=>{
      const NativeWorker=window.Worker;
      window.sourceComparisonTerminations=0;
      window.Worker=class extends NativeWorker {
        constructor(url,options){
          super(url,options);
          this.stall=String(url).endsWith('/source-diff-worker.mjs');
          if(this.stall)window.Worker=NativeWorker;
        }
        postMessage(...args){if(!this.stall)super.postMessage(...args);}
        terminate(){if(this.stall)window.sourceComparisonTerminations++;super.terminate();}
      };
    });
    await compareSource.click();
    await cancelSource.focus();
    await diff.getByText('Comparison timed out. No partial result was shown. Retry the same files or saved revisions.',{exact:true})
      .waitFor({timeout:14000});
    assert.equal(await page.evaluate(()=>window.sourceComparisonTerminations),1);
    assert.equal(await compareSource.evaluate(node=>node===document.activeElement),true);
    assert.equal(await diff.locator('li').count(),0);
    await compareSource.click();
    await diff.getByText('1 added line, 1 removed line.',{exact:true}).waitFor();
    console.log('Workshop source comparison recovery: a stalled real worker was terminated once, keyboard focus recovered, and the same inputs succeeded on retry.');
    await newFile.setInputFiles(input('same.user.js',header+'const old=1;\nkeep\n'));
    assert.equal(await diff.locator('li').count(),0);
    await compareSource.click();
    await diff.getByText('No differences in the two UTF-8 files.',{exact:true}).waitFor();
    console.log('Workshop source comparison: exact off-thread changed lines, literal code, cancel and retry, no script execution or network.');


    const scopePage=diff.getByLabel('Page URL for a class-overlap check (optional)',{exact:true});
    const twoScripts=(name,action,extra='')=>'// ==UserScript==\n// @name '+name+'\n// @match https://example.test/docs/*\n'+
      extra+'// ==/UserScript==\ndocument.documentElement.classList.'+action+"('wide');";
    const classPanel=diff.locator('#source-diff-class-review');
    await oldFile.setInputFiles(input('widen.user.js',twoScripts('Widen','add')));
    await newFile.setInputFiles(input('narrow.user.js',twoScripts('Narrow','remove')));
    await scopePage.fill('https://example.test/docs/page');
    await compareSource.click();
    await classPanel.getByText('documentElement class wide: current line 5 add; proposed line 5 remove.',{exact:true}).waitFor();
    await classPanel.getByText(/^Static clue only/).waitFor();
    const shadowed=twoScripts('Widen','add').replace(
      'document.documentElement.classList.add',
      'const document={documentElement:{classList:{add(){}}}};\ndocument.documentElement.classList.add',
    )+'\nglobalThis.classShadowFixtureRan=true;';
    await oldFile.setInputFiles(input('shadowed.user.js',shadowed));
    await compareSource.click();
    await classPanel.getByText(/^Class-overlap check unavailable\./).waitFor();
    assert.equal(await classPanel.getByText(/class wide/).count(),0,'a local document binding cannot imply a page class write');
    assert.equal(await page.evaluate(()=>globalThis.classShadowFixtureRan),undefined,'the reviewed source did not execute');
    assert.deepEqual(attempts,[],'the ambiguous source was compared locally');
    await oldFile.setInputFiles(input('widen.user.js',twoScripts('Widen','add')));
    await scopePage.fill('https://example.test/private/page');
    assert.equal(await classPanel.getByText(/class wide/).count(),0,'editing URL drops stale findings');
    await compareSource.click();
    await classPanel.getByText('The supported declarations do not place both scripts on this page.',{exact:true}).waitFor();
    await scopePage.fill('https://example.test/docs/page');
    await newFile.setInputFiles(input('narrow-excluded.user.js',twoScripts('Narrow','remove','// @exclude-match https://example.test/docs/*\n')));
    await compareSource.click();
    await classPanel.getByText('The supported declarations do not place both scripts on this page.',{exact:true}).waitFor();
    assert.equal(await classPanel.getByText(/class wide/).count(),0,'a declared exclusion prevents the overlap clue');
    assert.deepEqual(attempts,[],'class-overlap check cannot connect to any website');
    await scopePage.fill('');
    await newFile.setInputFiles(input('same.user.js',header+'const old=1;\nkeep\n'));
    console.log('Workshop class-overlap review: exact opposite literal writes on a shared page, stale and excluded clues clear, no execution or request.');

    const savedA=header+'const old=1;\nkeep\n';
    const savedB=header+rawFixture+'\nkeep\n';
    const receipt=await page.evaluate(async ({savedA,savedB})=>{
      const lib=await import('./src/workshop/local-library.mjs');
      const make=async text=>lib.previewLibraryFile(new Blob([text]));
      const a=await make(savedA),b=await make(savedB);
      const saved=await Promise.all([lib.saveLocalCopy(a),lib.saveLocalCopy(b)]);
      return {a:a.entry.id,b:b.entry.id,saved};
    },{savedA,savedB});
    assert.equal(receipt.a.length,64);
    assert.equal(receipt.b.length,64);
    assert.deepEqual(receipt.saved,['saved','saved']);
    await page.getByText('Compare two local script files',{exact:true}).click();
    await page.getByText('Compare two local script files',{exact:true}).click();
    await diff.getByText('Saved revisions are read only when you compare.',{exact:true}).waitFor();
    const beforeSaved=diff.getByLabel('Current saved revision');
    const afterSaved=diff.getByLabel('Proposed saved revision');
    await beforeSaved.selectOption(receipt.a);
    assert.equal(await oldFile.isDisabled(),true);
    assert.equal(await diff.locator('li').count(),0);
    await compareSource.click();
    await diff.getByText('No differences in the two UTF-8 files.',{exact:true}).waitFor();
    await afterSaved.selectOption(receipt.b);
    await compareSource.click();
    await diff.getByText('1 added line, 1 removed line.',{exact:true}).waitFor();
    assert.deepEqual(await diff.locator('pre').allTextContents(),['const old=1;',rawFixture]);
    const retainedSourceBytes=await page.evaluate(async ({a,b})=>{
      const lib=await import('./src/workshop/local-library.mjs');
      return Promise.all([a,b].map(async id=>new TextDecoder().decode(await lib.readLocalCopy(id))));
    },receipt);
    assert.deepEqual(retainedSourceBytes,[savedA,savedB],'comparison must not modify saved bytes');

    await page.evaluate(id=>new Promise((resolve,reject)=>{
      const request=indexedDB.open('mediaforge-workshop-inactive-v1',1);
      request.onerror=()=>reject(request.error);
      request.onsuccess=()=>{
        const db=request.result,tx=db.transaction('originals','readwrite');
        tx.oncomplete=()=>{db.close();resolve();};
        tx.onerror=()=>{db.close();reject(tx.error);};
        tx.objectStore('originals').put(new TextEncoder().encode('changed fixture bytes').buffer,id);
      };
    }),receipt.b);
    await compareSource.click();
    await diff.getByText('A saved revision no longer matches its fingerprint.',{exact:true}).waitFor();
    assert.equal(await diff.locator('li').count(),0);
    await page.evaluate(async id=>(await import('./src/workshop/local-library.mjs')).removeLocalCopy(id),receipt.b);
    await compareSource.click();
    await diff.getByText(/^A saved revision was removed/).waitFor();
    assert.equal(await diff.locator('li').count(),0);
    await afterSaved.selectOption('');
    assert.equal(await newFile.isEnabled(),true);
    await compareSource.click();
    await diff.getByText('No differences in the two UTF-8 files.',{exact:true}).waitFor();
    assert.deepEqual(attempts,[],'saved revision comparisons are local');
    await page.evaluate(async id=>(await import('./src/workshop/local-library.mjs')).removeLocalCopy(id),receipt.a);
    console.log('Workshop saved source comparison: exact saved bytes, mixed inputs, refusal after removal, no persistence or network by comparison.');
    if(!await page.locator('#performance').evaluate(node=>node.open))await page.getByText('Workshop performance',{exact:true}).click();
    const sourceTimings=page.locator('#operation-timing-rows li').filter({hasText:'Compare source text'});
    await sourceTimings.getByText(/in the comparison worker/).first().waitFor();
    assert.ok(await sourceTimings.getByText(/Complete .* elapsed/).count()>0);
    assert.ok(await sourceTimings.getByText(/Not accepted .* elapsed/).count()>0);
    await page.getByText('Workshop performance',{exact:true}).click();
    console.log('Workshop source timings: honest operation elapsed and separate worker time, completed and refused states.');

    await page.getByText('Edit a local script copy',{exact:true}).click();
    const editor=page.locator('#source-editor');
    const editorFile=editor.getByLabel('Script file to edit');
    const editorText=editor.getByLabel('Draft source text');
    const editorDownload=editor.getByRole('button',{name:'Download edited copy'});
    const editorInput='\uFEFF'+header+'const a=1;\r\n';
    await editorFile.setInputFiles(input('original.user.js',editorInput));
    await editor.getByText('Draft opened locally. The original is unchanged.',{exact:true}).waitFor();
    const [originalExport]=await Promise.all([page.waitForEvent('download'),editorDownload.click()]);
    await editor.getByText('Script draft saved. The draft remains in this tab.',{exact:true}).waitFor();
    assert.deepEqual(await fs.readFile(await originalExport.path()),Buffer.from(editorInput));
    const edited=(await editorText.inputValue()).replace('a=1','a=29');
    await editorText.fill(edited);
    await editorFile.setInputFiles(input('wrong.user.js',header+'const different=83;\n'));
    await editor.getByText(/^The edited draft is still open/).waitFor();
    assert.equal(await editorText.inputValue(),edited);
    const [draftExport]=await Promise.all([page.waitForEvent('download'),editorDownload.click()]);
    await editor.getByText('Script draft saved. The draft remains in this tab.',{exact:true}).waitFor();
    assert.deepEqual(await fs.readFile(await draftExport.path()),Buffer.from(editorInput.replace('a=1','a=29')));

    const reviewDraft=editor.getByRole('button',{name:'Review draft declarations',exact:true});
    await reviewDraft.click();
    await editor.getByText('No declaration changes. This does not check the JavaScript body.',{exact:true}).waitFor();
    await editorText.fill(edited.replace('// ==/UserScript==',
      '// @match https://never-load.invalid/*\n// @grant GM_getValue\n// ==/UserScript=='));
    assert.equal(await editor.locator('#source-editor-review-status').textContent(),'');
    await reviewDraft.click();
    await editor.getByText('2 declaration changes; 2 marked for review. No code was run.',{exact:true}).waitFor();
    const reviewRows=editor.locator('#source-editor-review-rows');
    await reviewRows.getByText('@grant / REVIEW',{exact:true}).waitFor();
    await reviewRows.getByText('@match / REVIEW',{exact:true}).waitFor();
    await reviewRows.getByText('https://never-load.invalid/*',{exact:true}).waitFor();
    assert.equal(await reviewRows.getByRole('link').count(),0);
    await editorText.fill(edited);
    assert.equal(await reviewRows.locator('li').count(),0);
    console.log('Workshop editor declaration review: scope and grants surfaced before save, invalidated after editing, no network or permission grant.');

    const syntax=editor.getByRole('button',{name:'Check JavaScript syntax',exact:true});
    await syntax.click();
    await editor.getByText('Valid script syntax (Acorn 8.19.0). No code was run.',{exact:true}).waitFor();
    await editorText.fill('const foo = ;');
    assert.equal(await editor.locator('#source-editor-syntax-status').textContent(),'');
    await syntax.click();
    await editor.getByText(/^Syntax error at line 1, column 13:/).waitFor();
    await editorText.fill('export const foo = 1; window.workshopParserFixture=true;');
    await syntax.click();
    await editor.getByText(/^Syntax error at line 1, column 1:/).waitFor();
    await editor.getByLabel('JavaScript syntax mode').selectOption('module');
    assert.equal(await editor.locator('#source-editor-syntax-status').textContent(),'');
    await syntax.click();
    await editor.getByText('Valid module syntax (Acorn 8.19.0). No code was run.',{exact:true}).waitFor();
    await editorText.fill([
      'setInterval(()=>{window.workshopParserFixture=true}, 8);',
      'document.querySelectorAll("*");',
      'watch.observe(document.body,{subtree:true,attributes:true});',
      'for (;;) { break; }',
      'setInterval(()=>document.querySelectorAll("article a"), 500);',
      'for(const row of rows){ document.body.offsetWidth; }',
      'setInterval(()=>fetch("https://example.invalid/source-never-requested"), 200);',
      'new MutationObserver(() => document.querySelectorAll(".item"));',
      'window.addEventListener("scroll", () => fetch("/private-fixture"));',
      'for (const row of list) document.addEventListener("focus", () => use(row));',
      'document.addEventListener("click", () => document.querySelectorAll(".item"));'
    ].join('\n'));
    await syntax.click();
    await editor.getByRole('heading',{name:'Potential performance hotspots',exact:true}).waitFor();
    const hints=editor.locator('#source-performance-warnings li');
    assert.equal(await hints.count(),10);
    assert.match(await hints.nth(0).textContent(),/^Line 1, column 1: Interval/);
    assert.match(await hints.nth(1).textContent(),/^Line 2, column 1: Query/);
    assert.match(await hints.nth(2).textContent(),/^Line 3, column 1: Subtree/);
    assert.match(await hints.nth(3).textContent(),/^Line 4, column 1: Open-ended/);
    assert.match(await hints.nth(4).textContent(),/^Line 5, column 17: This loop or interval queries the page repeatedly/);
    assert.match(await hints.nth(5).textContent(),/^Line 6, column 25: This loop or interval reads page layout repeatedly/);
    assert.match(await hints.nth(6).textContent(),/^Line 7, column 17: This loop or interval can repeat a request/);
    assert.doesNotMatch(await hints.nth(6).textContent(),/source-never-requested/);
    assert.match(await hints.nth(7).textContent(),/^Line 8, column 28: Inside a mutation observer callback. This callback queries the page repeatedly/);
    assert.match(await hints.nth(8).textContent(),/^Line 9, column 41: Inside a high-frequency event handler. This callback can repeat a request/);
    assert.match(await hints.nth(9).textContent(),/^Line 10, column 25: A new event handler can be added/);
    assert.doesNotMatch(await hints.nth(8).textContent(),/private-fixture/);
    console.log('Workshop callback diagnostics: exact observer, hot event and inline-listener findings without execution or destination disclosure.');
    console.log('Workshop repeated layout and requests: exact local draft locations without any network or destination disclosure.');
    await editorText.fill([
      '// ==UserScript==','// @name Local timer review fixture','// ==/UserScript==',
      'function repeat(){ globalThis.setTimeout(repeat, 500); }'
    ].join('\n'));
    await syntax.click();
    await editor.getByText(/Named function passes its own name to a short timeout/).waitFor();
    console.log('Workshop self-scheduled timer hint: isolated lexical finding shown from a reviewed draft without starting a timer.');
    const styleDraft=[
      'while (enabled) {',
      '  document.body.style.width = "600px";',
      '  const width = document.body.offsetWidth;',
      '}'
    ].join('\n');
    await editorText.fill(styleDraft);
    await syntax.click();
    const layoutHint=editor.locator('#source-performance-warnings li')
      .filter({hasText:/A layout-affecting style write is followed by a read on the same document element/});
    await layoutHint.waitFor();
    assert.equal(await editor.locator('#source-performance-warnings li').count(),1);
    assert.doesNotMatch(await layoutHint.textContent(),/600px/);
    const layoutJump=layoutHint.getByRole('button',{name:/Go to.*line 3, column 17/});
    await layoutJump.focus();
    await page.keyboard.press('Enter');
    assert.equal(await editorText.evaluate(field=>field.selectionStart),styleDraft.lastIndexOf('document'));
    assert.equal(await editorText.inputValue(),styleDraft);
    assert.deepEqual(attempts,[]);
    console.log('Workshop layout sequencing: source-only style write and layout read found at an exact keyboard target without exposing the value or modifying code.');
    const parallelDraft='Promise.all([fetch("/secret-parallel-url"), fetch("/secret-parallel-url")]);';
    await editorText.fill(parallelDraft);
    await syntax.click();
    const parallelHint=editor.locator('#source-performance-warnings li')
      .filter({hasText:/The same literal request appears twice in this parallel batch/});
    await parallelHint.waitFor();
    assert.equal(await editor.locator('#source-performance-warnings li').count(),1);
    assert.doesNotMatch(await parallelHint.textContent(),/secret-parallel-url/);
    await parallelHint.getByRole('button',{name:/Go to.*line 1/}).focus();
    await page.keyboard.press('Enter');
    assert.equal(await editorText.evaluate(field=>field.selectionStart),parallelDraft.lastIndexOf('fetch'));
    assert.equal(await editorText.inputValue(),parallelDraft);
    assert.deepEqual(attempts,[]);
    console.log('Workshop parallel requests: duplicate literal hint, exact keyboard location, and no request or address disclosure.');
    await editorText.fill(edited);
    assert.equal(await editor.locator('#source-performance').isVisible(),false);
    console.log('Workshop performance hints: exact draft lines, clear on edit, bounded static review without executing.');
    const diagnosticPrefix='// untouched\n'.repeat(32)+' '.repeat(420)+'/* 🦊 */ ';
    const syntaxDraft=diagnosticPrefix+'const foo = ;';
    await editorText.fill(syntaxDraft);
    await syntax.click();
    const syntaxJump=editor.getByRole('button',{name:/^Go to syntax error at line 33, column /});
    await syntaxJump.focus();
    await page.keyboard.press('Enter');
    const readCaret=()=>editorText.evaluate(field=>({
      focused:document.activeElement===field,start:field.selectionStart,end:field.selectionEnd,
      top:field.scrollTop,left:field.scrollLeft
    }));
    let caret=await readCaret();
    assert.deepEqual([caret.focused,caret.start,caret.end],[true,syntaxDraft.length-1,syntaxDraft.length]);
    assert(caret.top>0&&caret.left>0,'long syntax lines must scroll into the editor view');
    assert.equal(await editorText.inputValue(),syntaxDraft);
    const performanceDraft=diagnosticPrefix+'document.querySelectorAll("*");';
    await editorText.fill(performanceDraft);
    assert.equal(await syntaxJump.count(),0);
    await syntax.click();
    const hintJump=editor.getByRole('button',{name:/^Go to line 33, column /});
    await hintJump.focus();
    await page.keyboard.press('Space');
    caret=await readCaret();
    assert.deepEqual([caret.focused,caret.start,caret.end],[true,diagnosticPrefix.length,diagnosticPrefix.length+1]);
    assert(caret.top>0&&caret.left>0,'long hotspot lines must scroll into the editor view');
    assert.equal(await editorText.inputValue(),performanceDraft);
    await editorText.fill(edited);
    assert.equal(await hintJump.count(),0);
    console.log('Workshop diagnostic navigation: keyboard jumps to exact syntax and hotspot positions, scrolls long drafts, and clears stale actions without editing.');
    const timingsPanel=page.locator('#performance');
    if(!await timingsPanel.evaluate(panel=>panel.open))await timingsPanel.locator(':scope > summary').click();
    await page.getByRole('button',{name:'Clear timings',exact:true}).click();
    const syntaxTimings=timingsPanel.locator('#operation-timing-rows li').filter({hasText:'Check draft syntax and patterns'});
    await page.evaluate(()=>{
      const Native=window.Worker;
      window.restoreSyntaxWorker=()=>{window.Worker=Native;delete window.restoreSyntaxWorker;};
      window.Worker=class extends Native {
        constructor(url,options){super(url,options);this.hold=String(url).endsWith('/source-syntax-worker.mjs');}
        postMessage(...args){if(!this.hold)super.postMessage(...args);}
      };
    });
    await syntax.click();
    await editor.locator('#source-editor-syntax-status').getByText(/^Checking JavaScript syntax locally/).waitFor({timeout:3000});
    await editorText.fill(edited+'\n// Edited while the worker was pending');
    await syntaxTimings.first().getByText(/^Canceled/).waitFor();
    assert.equal(await syntaxTimings.first().getByText(/parser worker/).count(),0);
    await page.evaluate(()=>window.restoreSyntaxWorker());
    await syntax.click();
    await editor.getByText('Valid module syntax (Acorn 8.19.0). No code was run.',{exact:true}).waitFor();
    await syntaxTimings.first().getByText(/in the parser worker/).waitFor();
    const timingText=await syntaxTimings.first().textContent();
    assert.match(timingText,/Complete.*elapsed/);
    assert.doesNotMatch(timingText,/Edited while/);
    await page.getByRole('button',{name:'Clear timings',exact:true}).click();
    assert.equal(await syntaxTimings.count(),0);
    console.log('Workshop parser timing: elapsed and worker time are separate, a draft edit cancels precisely, and all timings can be cleared.');

    assert.equal(await page.evaluate(()=>window.workshopParserFixture),undefined);
    assert.deepEqual(attempts,[],'static syntax check did not execute or fetch anything');
    await editorText.fill(edited);
    console.log('Workshop editor syntax: located classic and module syntax errors offline without executing the draft.');
    await editor.getByRole('button',{name:'Save inactive copy'}).click();
    await editor.getByText('Saved a separate inactive copy. Nothing was installed or run.',{exact:true}).waitFor();
    await editorFile.setInputFiles(input('next.user.js',header+'const nextDraft=84;\r\n'));
    await editor.getByText('Draft opened locally. The original is unchanged.',{exact:true}).waitFor();
    assert.match(await editorText.inputValue(),/nextDraft=84/);
    await editor.getByRole('button',{name:'Discard draft'}).click();
    assert.equal(await editorText.isVisible(),false);
    assert.deepEqual(attempts,[],'an editor with only local files must not reach a site');
    console.log('Workshop local editor: untouched byte-exact export, edited BOM and CRLF retention, dirty-tab preservation, and explicit inactive copy.');

    const compatSource=[
      '// ==UserScript==','// @name Scoped syntax fixture','// @grant GM_log',
      '// @match https://private-example.invalid/tutorial/*','// @exclude-match https://private-example.invalid/tutorial/skip',
      '// @run-at document-start','// ==/UserScript==','window.workshopParserFixture=true;'
    ].join('\r\n');
    await editor.getByLabel('Script file to edit',{exact:true}).setInputFiles({
      name:'compatibility-fixture.user.js',mimeType:'text/javascript',buffer:Buffer.from(compatSource)});
    await editor.getByText(/^Draft opened locally/).waitFor();
    await editor.getByText('Check scoped companion compatibility',{exact:true}).click();
    const compatibility=editor.locator('#source-editor-companion');
    const compatOrigin=compatibility.getByLabel('Exact HTTPS origin',{exact:true});
    const compatCheck=compatibility.getByRole('button',{name:'Check companion compatibility',exact:true});
    await compatOrigin.fill('https://private-example.invalid/private-token');
    await compatCheck.click();
    await compatibility.getByText('Enter an exact HTTPS origin without a path, port, or wildcard.',{exact:true}).waitFor();
    await compatOrigin.fill('https://private-example.invalid');
    await compatCheck.click();
    await compatibility.getByText(/^This draft passes local declaration and classic syntax checks/).waitFor();
    await compatibility.getByText('Matching paths: 1; exclusions: 1',{exact:true}).waitFor();
    await compatibility.getByText('Timing: document-start',{exact:true}).waitFor();
    await compatibility.getByText('Declared grants: GM_log',{exact:true}).waitFor();
    assert.equal(await compatibility.getByLabel('Draft SHA-256',{exact:true}).inputValue(),digest(Buffer.from(compatSource)));
    assert.doesNotMatch(await compatibility.locator('#source-editor-companion-rows').textContent(),/private-example|private-token|window\./);
    await compatibility.getByText('MediaForge userscript engine: not included in this build.',{exact:true}).waitFor();
    await compatibility.getByText(/^External userscript manager: not inspected/).waitFor();
    await compatibility.getByText(/^Hybrid execution: not coordinated/).waitFor();
    const reviewReceipt=compatibility.getByRole('button',{name:'Download local review receipt',exact:true});
    const [modeDownload]=await Promise.all([page.waitForEvent('download'),reviewReceipt.click()]);
    const reviewJson=await fs.readFile(await modeDownload.path(),'utf8');
    assert.doesNotMatch(reviewJson,/private-example|private-token|workshopParserFixture|Scoped syntax fixture/);
    assert.deepEqual(JSON.parse(reviewJson),{
      format:'mediaforge-workshop-local-review',version:1,draftSha256:digest(Buffer.from(compatSource)),
      draftBytes:Buffer.byteLength(compatSource),scopedCompanionCheck:'declarations-and-classic-syntax-passed',
      matchingPathCount:1,excludedPathCount:1,declaredGrants:['GM_log'],timing:'document-start',
      mediaForgeScriptEngine:'not-declared',externalManager:'not-inspected',hybridExecution:'not-coordinated',
      scriptSafety:'not-assessed',executedByReview:false,
    });
    await compatibility.getByText('Review receipt saved. No script or site address is included.',{exact:true}).waitFor();
    await compatOrigin.fill('https://private-example.invalid/changed-origin');
    assert.equal(await reviewReceipt.count(),0);
    await compatOrigin.fill('https://private-example.invalid');
    await compatCheck.click();
    await reviewReceipt.waitFor();
    assert.deepEqual(attempts,[],'a compatibility check cannot contact the stated site');
    assert.equal(await page.evaluate(()=>window.workshopParserFixture),undefined,'a compatibility check does not run reviewed code');
    const initialText=await editorText.inputValue();
    const malformed=initialText.replace('window.workshopParserFixture=true;','const privateDraftMarker = ;');
    await editorText.fill(malformed);
    assert.equal(await reviewReceipt.count(),0);
    await compatCheck.click();
    await compatibility.getByText(/classic JavaScript syntax error/).waitFor();
    const jump=compatibility.getByRole('button',{name:'Go to syntax error at line 8, column 28',exact:true});
    await jump.focus();
    await jump.press('Enter');
    assert.deepEqual(await editorText.evaluate(node=>[node===document.activeElement,node.selectionStart]),
      await editorText.evaluate(node=>[true,node.value.lastIndexOf(';')]));
    await editorText.fill(initialText);
    assert.equal(await jump.count(),0,'edited drafts must remove stale syntax actions');
    assert.doesNotMatch(await compatibility.locator('#source-editor-companion-status').textContent(),/privateDraftMarker/);
    assert.deepEqual(attempts,[],'the syntax refusal does not execute or request anything');
    console.log('Workshop companion syntax preflight: rejected a broken classic script and jumped to its exact local position without executing it.');
    await editorText.fill((await editorText.inputValue()).replace('GM_log','GM_setValue'));
    assert.equal(await compatibility.locator('#source-editor-companion-rows li').count(),0);
    await compatCheck.click();
    await compatibility.getByText(/Unsupported: GM_setValue\./).waitFor();
    await editorText.fill((await editorText.inputValue()).replace('// @grant GM_setValue','// @grant GM_log\n// @require https://private-example.invalid/secret-script'));
    await compatCheck.click();
    await compatibility.getByText(/cannot honor @require/).waitFor();
    assert.doesNotMatch(await compatibility.locator('#source-editor-companion-status').textContent(),/private-example|secret-script/);
    assert.deepEqual(attempts,[],'refused declarations never fetch their dependencies');
    const editedCompat=compatSource.replace('GM_log','GM_setValue');
    // A textarea contains normalized LF. Feeding CRLF to trusted keyboard
    // insertion depends on browser/platform line-break handling.
    const normalizedCompat=editedCompat.replace(/\r\n/g,'\n');
    await editorText.fill(normalizedCompat);
    assert.equal(await editorText.inputValue(),normalizedCompat);
    console.log('Workshop companion refusal: exact unsupported API and declaration labels without source URLs or requests.');
    const editDownload=editor.getByRole('button',{name:'Download edited copy',exact:true});
    const beforeRefusal=await page.evaluate(async()=>(await chrome.downloads.search({})).map(item=>item.id));
    await page.evaluate(()=>{
      const api=chrome.downloads, original=api.download;
      api.download=()=>{
        api.download=original;
        return Promise.reject(new Error('Fixture browser refused this draft download.'));
      };
    });
    await editDownload.click();
    const editorSaveStatus=editor.locator('#source-editor-status');
    await editorSaveStatus.filter({hasText:/^Script draft save not confirmed.*Fixture browser refused this draft download.*draft remains/}).waitFor({timeout:5000})
      .catch(async error=>{throw Error('Edited save reported: '+await editorSaveStatus.textContent(),{cause:error});});
    assert.deepEqual(await page.evaluate(async()=>(await chrome.downloads.search({})).map(item=>item.id)),beforeRefusal);
    await editorFile.setInputFiles(input('refused.user.js',header+'const notOpened=99;\n'));
    await editor.getByText(/^The edited draft is still open/).waitFor();
    assert.equal(await editorText.inputValue(),normalizedCompat);
    const [editorRestored]=await Promise.all([page.waitForEvent('download'),editDownload.click()]);
    await editor.getByText('Script draft saved. The draft remains in this tab.',{exact:true}).waitFor();
    assert.deepEqual(await fs.readFile(await editorRestored.path()),Buffer.from(editedCompat));
    await editorFile.setInputFiles(input('successor.user.js',header+'const successor=16;\r\n'));
    await editor.getByText('Draft opened locally. The original is unchanged.',{exact:true}).waitFor();
    assert.match(await editorText.inputValue(),/successor=16/);
    await editorText.fill(header.replaceAll('\r\n','\n')+'const duringSave=10;\n');
    await page.evaluate(()=>{
      const api=chrome.downloads, original=api.download;
      api.download=options=>new Promise((resolve,reject)=>{
        window.finishDraftSave=()=>{
          delete window.finishDraftSave;api.download=original;
          Promise.resolve(original.call(api,options)).then(resolve,reject);
        };
      });
    });
    await editDownload.click();
    await page.waitForFunction(()=>typeof window.finishDraftSave==='function');
    await editorText.fill(header.replaceAll('\r\n','\n')+'const duringSave=11;\n');
    const [olderDraft]=await Promise.all([page.waitForEvent('download'),page.evaluate(()=>window.finishDraftSave())]);
    await editor.getByText(/Newer edits are still unsaved/).waitFor();
    assert.match((await fs.readFile(await olderDraft.path(),'utf8')),/duringSave=10/);
    await editorFile.setInputFiles(input('not-yet.user.js',header+'const notOpened=88;\n'));
    await editor.getByText(/^The edited draft is still open/).waitFor();
    assert.match(await editorText.inputValue(),/duringSave=11/);
    await editor.getByRole('button',{name:'Discard draft'}).click();
    console.log('Workshop scoped compatibility review: verified exact draft declarations offline and refused unsupported grants before any installation.');
    console.log('Workshop edited export: refused browser save is visible in Studio and retry saves exact edited bytes.');

    const leavePage=await context.newPage();
    await leavePage.goto(prefix+'/workshop.html');
    const leaveEditor=leavePage.locator('#source-editor');
    await leaveEditor.getByText('Edit a local script copy',{exact:true}).click();
    const leaveSource=header+'const leaveFixture=1;\r\n';
    await leaveEditor.getByLabel('Script file to edit',{exact:true})
      .setInputFiles(input('leave-guard.user.js',leaveSource));
    await leaveEditor.getByText('Draft opened locally. The original is unchanged.',{exact:true}).waitFor();
    const leaveText=leaveEditor.getByLabel('Draft source text',{exact:true});
    const leaveEdit=leaveSource.replaceAll('\r\n','\n').replace('leaveFixture=1','leaveFixture=2');
    await leaveText.fill(leaveEdit);
    assert.equal(await leavePage.evaluate(()=>navigator.userActivation.hasBeenActive),true);
    const [leaveDialog]=await Promise.all([
      leavePage.waitForEvent('dialog',{timeout:5000}),
      leavePage.close({runBeforeUnload:true}),
    ]);
    const leaveDialogType=leaveDialog.type();
    await leaveDialog.dismiss();
    assert.equal(leaveDialogType,'beforeunload');
    assert.equal(await leaveText.inputValue(),leaveEdit,'choosing to stay must preserve the draft');
    const [savedLeaveFile]=await Promise.all([
      leavePage.waitForEvent('download',{timeout:5000}),
      leaveEditor.getByRole('button',{name:'Download edited copy',exact:true}).click(),
    ]);
    await leaveEditor.getByText('Script draft saved. The draft remains in this tab.',{exact:true}).waitFor();
    assert.deepEqual(await fs.readFile(await savedLeaveFile.path()),Buffer.from(leaveSource.replace('leaveFixture=1','leaveFixture=2')));
    let confirmedLeaveDialog;
    leavePage.on('dialog',async dialog=>{confirmedLeaveDialog=dialog.type();await dialog.accept();});
    assert.equal(await leavePage.evaluate(()=>navigator.userActivation.hasBeenActive),true);
    // Playwright 1.56.1 can swallow the second page.close() after a dismissed
    // beforeunload (upstream #37597). Send the same native TAB_CLOSE command.
    const leaveCloseSession=await context.newCDPSession(leavePage);
    await Promise.all([
      leavePage.waitForEvent('close',{timeout:5000}),
      leaveCloseSession.send('Page.close'),
    ]);
    assert.equal(leavePage.isClosed(),true);
    assert.equal(confirmedLeaveDialog,undefined,'a confirmed exact save must not leave a stale close prompt');
    assert.deepEqual(attempts,[],'the Studio leave guard must not contact a site');
    console.log('Workshop Studio leave guard: native close warning preserved the unsaved draft, and exact confirmed export allowed a clean tab close.');

    const draftLibrarySaved=page.locator('#local-library');
    if(!await draftLibrarySaved.evaluate(node=>node.open))await draftLibrarySaved.locator('summary').click();
    const openSavedDraft=draftLibrarySaved.getByRole('button',{name:'Edit a copy of Diff fixture',exact:true});
    await openSavedDraft.click();
    await editor.getByText(/^Draft opened from your saved revision /).waitFor();
    assert.equal(await editorText.inputValue(),edited);
    const secondPatch=edited.replace('a=29','a=71');
    await editorText.fill(secondPatch);
    await openSavedDraft.click();
    await editor.getByText(/^The edited draft is still open. Save or discard it before opening another revision/).waitFor();
    assert.equal(await editorText.inputValue(),secondPatch);
    await editor.getByRole('button',{name:'Discard draft'}).click();
    await openSavedDraft.click();
    await editor.getByText(/^Draft opened from your saved revision /).waitFor();
    assert.equal(await editorText.inputValue(),edited,'editing a saved revision must not overwrite its bytes');
    assert.deepEqual(attempts,[],'opening a saved revision cannot contact a website');
    console.log('Workshop edit saved copy: direct verified library open, guard against losing edits, and original preserved.');
    const checkHistoryRefusal=async ({action,region,requestCount,error})=>{
      const before=requestCount();
      await action.click();
      await region.getByText(error,{exact:true}).waitFor({timeout:12000});
      assert.equal(requestCount(),before+1,'refused history uses one explicit metadata request');
      assert.equal(await region.locator('#catalog-history-rows > li').count(),0);
      assert.equal(await region.locator('#catalog-history-follow-action button, #catalog-history-follow-action a').count(),0);
      assert.deepEqual(attempts,[],'refused history must not request scripts or assets');
    };
    const historyRequests=[]; let madeNewRevision=false,greasyHistoryFault=null;
    const slug='24204-picviewer-ce';
    await context.route('https://api.greasyfork.org/en/scripts/'+slug+'/versions.json',async route=>{
      const req=route.request();
      assert.equal(req.method(),'GET');
      assert.equal(req.headers().cookie,undefined);
      assert.equal(req.headers().referer,undefined);
      historyRequests.push(req.url());
      if(process.env.MFGX_CATALOG_LIVE==='1')return route.continue();
      const revision=(id,date)=>({version:'2026.1.31.1',created_at:date,
        url:'https://api.greasyfork.org/en/scripts/'+slug+'?version='+id,
        code_url:'https://never-load.invalid/do-not-download.user.js'});
      if(greasyHistoryFault==='calendar')
        return route.fulfill({json:[revision(1745796,'2025-02-29T14:45:00Z')]});
      if(greasyHistoryFault==='conflict')
        return route.fulfill({json:[revision(1745796,'2026-01-31T14:45:00Z'),
          {...revision(1745796,'2026-02-01T00:00:00Z'),version:'conflicting version'}]});
      return route.fulfill({json:[
        ...(madeNewRevision?[revision(1745796,'2026-01-31T14:45:00Z')]:[]),
        revision(1745758,'2026-01-31T09:37:26Z'),revision(1745794,'2026-01-31T10:58:50.000Z'),
        {...revision(1745795,'2026-01-31T12:38:50Z'),url:'https://never-load.invalid/other-script?version=1745795'}
      ]});
    });
    await query.fill('Picviewer CE');
    await searchRemote.click();
    const pic=remote.locator('#catalog-remote-rows > li').filter({has:page.getByText('Picviewer CE+',{exact:true})});
    await pic.getByRole('button',{name:'Check revision history'}).waitFor();
    assert.deepEqual(historyRequests,[],'search must not prefetch history');
    await pic.getByRole('button',{name:'Check revision history'}).click();
    const history=remote.getByRole('region',{name:'Picviewer CE+ · revision history'});
    const later=history.getByRole('link',{name:'View revision 1745794 on Greasy Fork'});
    const older=history.getByRole('link',{name:'View revision 1745758 on Greasy Fork'});
    await later.waitFor();await older.waitFor();
    assert.equal(await later.getAttribute('href'),'https://greasyfork.org/en/scripts/'+slug+'?version=1745794');
    assert.equal(await older.getAttribute('href'),'https://greasyfork.org/en/scripts/'+slug+'?version=1745758');
    assert.match(await later.locator('..').innerText(),/2026\.1\.31\.1[\s\S]*Version label reused/);
    assert.match(await older.locator('..').innerText(),/2026\.1\.31\.1[\s\S]*Version label reused/);
    assert.equal(historyRequests.length,1);
    assert.deepEqual(attempts,[],'history must only request exact public metadata and no script files');

    await history.getByRole('button',{name:/^Follow from revision /}).click();
    const follow=remote.getByText('Followed public scripts',{exact:true});
    const check=remote.getByRole('button',{name:'Check Picviewer CE+ for updates',exact:true});
    await check.waitFor();
    assert.equal(historyRequests.length,1,'following should not make a network request');
    await page.reload();
    await page.getByText('Search public scripts',{exact:true}).click();
    await follow.click();
    await check.waitFor();
    assert.equal(historyRequests.length,1,'opening saved follows after reload must not check history');
    await check.click();
    await remote.getByText(/^The latest published revision matches the one you remembered/).waitFor();
    assert.equal(historyRequests.length,2);
    if(process.env.MFGX_CATALOG_LIVE!=='1'){
      madeNewRevision=true;
      await check.click();
      await remote.getByText(/^A newer published revision has the same version label/).waitFor();
      await check.click();
      await remote.getByText(/^A newer published revision has the same version label/).waitFor();
      await history.getByRole('button',{name:'Remember newer revision'}).click();
      await remote.getByText('Remembered revision 1745796 · 2026.1.31.1',{exact:true}).waitFor();
      assert.equal(historyRequests.length,4,'remembering alone must not check for changes');
      for(const [fault,error] of [
        ['conflict','Greasy Fork returned conflicting records for the same revision. Retry the history check.'],
        ['calendar','Greasy Fork did not return usable revision metadata.'],
      ]){
        greasyHistoryFault=fault;
        await checkHistoryRefusal({action:check,region:history,requestCount:()=>historyRequests.length,error});
        await remote.locator('#catalog-follows-rows').getByText(/Remembered revision 1745796/).waitFor();
      }
      greasyHistoryFault=null;
      await check.click();
      await remote.getByText(/^The latest published revision matches the one you remembered/).waitFor();
      assert.equal(historyRequests.length,7,'recovery is explicit and the same baseline is retained');
      assert.deepEqual(attempts,[]);
    }
    await remote.getByRole('button',{name:'Unfollow Picviewer CE+'}).click();
    await remote.getByText('Removed Picviewer CE+ from this browser’s follows.',{exact:true}).waitFor();
    assert.equal(await check.count(),0);
    await page.reload();
    await page.getByText('Search public scripts',{exact:true}).click();
    await follow.click();
    await remote.getByText(/^No follows yet/).waitFor();
    assert.deepEqual(attempts,[],'follow, reload, remember and unfollow must not add external requests');
    console.log('Workshop Greasy Fork follows: persisted manual checks, same-label changes, explicit baselines, and clean removal without background requests.');
    await query.fill('edit search');
    assert.equal(await history.isVisible(),false);
    console.log('Workshop Greasy Fork history: distinct published revisions sharing the same version label, only one explicit metadata request, no script files fetched.');


    const catRequests=[],catHistoryRequests=[];
    let newCatStable=false,catHistoryConflict=false;
    const historyFixtureId=process.env.MFGX_SCRIPTCAT_HISTORY_LIVE==='1'?3045:6345;
    await context.route('https://scriptcat.org/api/v2/scripts/'+historyFixtureId+'/versions?*',async route=>{
      const req=route.request(),url=new URL(req.url());
      assert.equal(url.search,'?page=1&size=20');
      assert.equal(req.method(),'GET');
      assert.equal(req.headers().cookie,undefined);
      assert.equal(req.headers().referer,undefined);
      catHistoryRequests.push(req.url());
      if(process.env.MFGX_SCRIPTCAT_HISTORY_LIVE==='1')return route.continue();
      const meta={script_id:historyFixtureId,status:1,version:'1.1',createtime:1806000000};
      if(catHistoryConflict)
        return route.fulfill({json:{code:0,data:{total:2,list:[
          {...meta,id:386,is_pre_release:2},{...meta,id:386,is_pre_release:1}
        ]}}});
      return route.fulfill({json:{code:0,data:{total:2,list:[
        {...meta,id:newCatStable?386:381,is_pre_release:2},
        {...meta,id:392,is_pre_release:1,meta_json:{url:'https://never-load.invalid/hidden'}}
      ]}}});
    });
    let releasePairedFailure;
    const pairedFailure=new Promise(resolve=>{releasePairedFailure=resolve;});
    await context.route('https://scriptcat.org/api/v2/scripts?*',async route=>{
      const req=route.request(),url=new URL(req.url());
      assert.equal(req.method(),'GET');assert.equal(req.headers().cookie,undefined);
      assert.equal(req.headers().referer,undefined);
      assert.ok(['YouTube','both rate limit','privacy browser'].includes(url.searchParams.get('keyword')));
      assert.equal(url.searchParams.get('size'),'12');
      catRequests.push(req.url());
      if(url.searchParams.get('keyword')==='both rate limit'){await pairedFailure;return route.fulfill({status:429,body:'wait'});}
      if(process.env.MFGX_SCRIPTCAT_LIVE==='1'||(url.searchParams.get('keyword')==='privacy browser'&&process.env.MFGX_PAIRED_CATALOG_LIVE==='1'))return route.continue();
      return route.fulfill({json:{code:0,data:{list:[
        {id:historyFixtureId,name:'ScriptCat fixture',description:'Text only.',username:'Fixture contributor',
          script:{version:'1.1'},url:'https://never-load.invalid/script'}
      ]}}});
    });
    const savedGreasy=catalogRequests.length;
    const sourceChoice=remote.getByLabel('Catalog source');
    await sourceChoice.selectOption('scriptcat');
    await remote.getByLabel('ScriptCat search words').fill('YouTube');
    assert.equal(catRequests.length,0);
    await remote.getByRole('button',{name:'Search ScriptCat',exact:true}).click();
    const cat=remote.getByRole('link',{name:'Review listing on ScriptCat'});
    await cat.first().waitFor();
    assert.match(await cat.first().getAttribute('href'),/^https:\/\/scriptcat\.org\/en\/script-show-page\/[1-9]\d*$/);
    assert.equal(await cat.first().getAttribute('rel'),'noopener noreferrer');
    assert.equal(await remote.getByRole('button',{name:'Check revision history',exact:true}).count(),0);
    assert.equal(catRequests.length,1);
    assert.equal(catalogRequests.length,savedGreasy,'the other provider must not receive the same query');
    if(process.env.MFGX_SCRIPTCAT_LIVE!=='1'){
      assert.equal(catHistoryRequests.length,0,'search never fetches ScriptCat version history');
      const historyAction=remote.getByRole('button',{name:'Check ScriptCat versions',exact:true}).first();
      await page.evaluate(()=>{
        const send=Worker.prototype.postMessage, stop=Worker.prototype.terminate, set=window.setTimeout;
        const held=new WeakSet();
        window.workshopHistoryBudget={timers:0,stopped:0,restore(){
          Worker.prototype.postMessage=send;Worker.prototype.terminate=stop;window.setTimeout=set;
          delete window.workshopHistoryBudget;
        }};
        Worker.prototype.postMessage=function(payload,...args){
          if(payload?.type==='scriptcat-history'){held.add(this);return;}
          return send.call(this,payload,...args);
        };
        Worker.prototype.terminate=function(){
          if(held.has(this))window.workshopHistoryBudget.stopped++;
          return stop.call(this);
        };
        window.setTimeout=(fn,ms,...args)=>{
          if(ms===10000){window.workshopHistoryBudget.timers++;return set(fn,40,...args);}
          return set(fn,ms,...args);
        };
      });
      await historyAction.click();
      await remote.getByText('ScriptCat history did not finish. You can retry.',{exact:true}).waitFor();
      assert.deepEqual(await page.evaluate(()=>{
        const {timers,stopped}=window.workshopHistoryBudget;
        window.workshopHistoryBudget.restore();return {timers,stopped};
      }),{timers:1,stopped:1});
      assert.equal(catHistoryRequests.length,0);
      console.log('Workshop history worker: an unresponsive worker stops once and the explicit retry remains available.');
      await historyAction.click();
      const scHistory=remote.getByRole('region',{name:'ScriptCat fixture \u00b7 revision history'});
      const reviewVersions=scHistory.getByRole('link',{name:'Review version history on ScriptCat',exact:true});
      await reviewVersions.waitFor();
      assert.equal(await reviewVersions.getAttribute('href'),'https://scriptcat.org/en/script-show-page/'+historyFixtureId+'/version');
      assert.equal(await reviewVersions.getAttribute('rel'),'noopener noreferrer');
      if(process.env.MFGX_SCRIPTCAT_HISTORY_LIVE!=='1'){
        await scHistory.getByText('Prerelease \u00b7 Revision 392',{exact:true}).waitFor();
        await scHistory.getByText('Stable \u00b7 Revision 381',{exact:true}).waitFor();
        assert.equal(await scHistory.getByText(/Version label reused/).count(),2);
      }else await scHistory.getByText(/(?:Stable|Prerelease) \u00b7 Revision [1-9]/).first().waitFor();
      assert.equal(catHistoryRequests.length,1);
      assert.equal(await remote.getByRole('button',{name:'Check ScriptCat fixture on ScriptCat for updates',exact:true}).count(),0);
      assert.deepEqual(attempts,[],'history requests must not fetch code or embedded provider URLs');
      console.log('Workshop ScriptCat history: one explicit public metadata request, canonical review link, no script execution or follow.');
      if(process.env.MFGX_SCRIPTCAT_HISTORY_LIVE!=='1'){
        await scHistory.getByRole('button',{name:'Follow stable from revision 381',exact:true}).click();
        const catCheck=remote.getByRole('button',{name:'Check ScriptCat fixture on ScriptCat for updates',exact:true});
        await catCheck.waitFor();
        assert.equal(catHistoryRequests.length,1,'Saving a stable follow must stay local');
        await follow.click();
        await follow.click();
        await catCheck.waitFor();
        assert.equal(catHistoryRequests.length,1,'Opening follows must not poll');
        await catCheck.click();
        await remote.getByText(/^The latest published revision matches the one you remembered/).waitFor();
        assert.equal(catHistoryRequests.length,2);
        newCatStable=true;
        await catCheck.click();
        await remote.getByText(/^A newer published revision has the same version label/).waitFor();
        await scHistory.getByRole('button',{name:'Remember newer stable revision',exact:true}).click();
        await remote.locator('#catalog-follows-rows').getByText(/Remembered revision 386/).waitFor();
        assert.equal(catHistoryRequests.length,3);
        await remote.getByRole('button',{name:'Unfollow ScriptCat fixture on ScriptCat',exact:true}).click();
        await catCheck.waitFor({state:'hidden'});
        assert.equal(catHistoryRequests.length,3);
        catHistoryConflict=true;
        await checkHistoryRefusal({action:historyAction,region:scHistory,requestCount:()=>catHistoryRequests.length,
          error:'ScriptCat returned conflicting records for the same revision. Retry the history check.'});
        assert.equal(await catCheck.count(),0,'refusal cannot create a new stable follow');
        catHistoryConflict=false;
        await historyAction.click();
        await scHistory.getByText('Stable \u00b7 Revision 386',{exact:true}).waitFor();
        assert.equal(catHistoryRequests.length,5);
        assert.deepEqual(attempts,[]);
        console.log('Workshop ScriptCat stable follows: newer stable identified below a prerelease without background polling or code downloads.');
      }
    }
    await sourceChoice.selectOption('greasyfork');
    assert.equal(await cat.count(),0);
    assert.deepEqual(attempts,[],'catalog must not contact other resources or script files');
    console.log('Workshop ScriptCat discovery: one explicit provider-scoped search, attributed listing pages, no fan-out or script code.');
    const githubRequests=[];
    await context.route('https://api.github.com/search/repositories?*',async route=>{
      const req=route.request(),url=new URL(req.url());
      assert.equal(req.method(),'GET');
      for(const h of ['cookie','referer','authorization'])assert.equal(req.headers()[h],undefined);
      assert.equal(url.searchParams.get('q'),'"userscripts" topic:userscript in:name,description is:public');
      assert.equal(url.searchParams.get('per_page'),'12');
      githubRequests.push(req.url());
      if(process.env.MFGX_GITHUB_CATALOG_LIVE==='1')return route.continue();
      const listed={id:987,name:'UserScripts',full_name:'hoothin/UserScripts',owner:{login:'hoothin'},
        topics:['userscript'],html_url:'https://github.com/hoothin/UserScripts',private:false,visibility:'public',
        description:'Fixture description.',license:{spdx_id:'NOASSERTION'},archived:false};
      return route.fulfill({json:{items:[listed,{...listed,id:555,private:true},{...listed,id:777}]}});
    });
    await sourceChoice.selectOption('github');
    await remote.getByLabel('GitHub search words').fill('userscripts');
    assert.equal(githubRequests.length,0);
    await remote.getByRole('button',{name:'Search GitHub',exact:true}).click();
    const link=remote.getByRole('link',{name:'Review repository on GitHub',exact:true}).first();
    await link.waitFor();
    assert.match(await link.getAttribute('href'),/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/);
    if(process.env.MFGX_GITHUB_CATALOG_LIVE!=='1'){
      assert.equal(await link.getAttribute('href'),'https://github.com/hoothin/UserScripts');
      await remote.getByText('Repository license not reported.',{exact:true}).waitFor();
      assert.equal(await remote.getByRole('link',{name:'Review repository on GitHub',exact:true}).count(),1);
    }
    assert.equal(await remote.getByRole('button',{name:'Check revision history',exact:true}).count(),0);
    assert.equal(githubRequests.length,1);
    assert.equal(catRequests.length,1);
    assert.equal(catalogRequests.length,savedGreasy);
    assert.deepEqual(attempts,[],'a GitHub search may not fetch repositories or executable script files');
    console.log('Workshop GitHub discovery: one explicit anonymous repository search, canonical links, no source fetch.');
    if(process.env.MFGX_GITHUB_CATALOG_LIVE!=='1'){
      let releaseRequests=0,releaseFault=null;
      await context.route('https://api.github.com/repos/hoothin/UserScripts/releases?*',async route=>{
        releaseRequests++;
        const req=route.request(),url=new URL(req.url());
        assert.equal(req.method(),'GET');assert.equal(url.search,'?per_page=10');
        for(const h of ['cookie','referer','authorization'])assert.equal(req.headers()[h],undefined);
        const row={id:62,draft:false,prerelease:false,tag_name:'v1.0',published_at:'2026-01-01T01:23:45Z',
          url:'https://api.github.com/repos/hoothin/UserScripts/releases/62',
          html_url:'https://github.com/hoothin/UserScripts/releases/tag/v1.0',
          assets:[{browser_download_url:'https://never-load.invalid/asset.zip'}],body:'Do not display release-note contents.'};
        if(releaseFault==='calendar')
          return route.fulfill({json:[{...row,published_at:'2025-02-29T01:23:45Z'}]});
        if(releaseFault==='conflict')
          return route.fulfill({json:[row,{...row,tag_name:'v9.0',
            html_url:row.html_url.replace('v1.0','v9.0')}]});
        await route.fulfill({json:[row,{...row,id:63,prerelease:true,tag_name:'preview/v1.1',
          url:row.url.replace('/62','/63'),html_url:row.html_url.replace('v1.0','preview%2Fv1.1')},
          {...row,id:64,url:row.url.replace('/62','/64'),draft:true},
          {...row,id:65,url:row.url.replace('/62','/65'),html_url:'https://github.com/different/project/releases/tag/v1.0'}]});
      });
      assert.equal(releaseRequests,0,'Searching does not fetch release history');
      const releaseAction=remote.getByRole('button',{name:'Check GitHub releases',exact:true});
      await releaseAction.click();
      const releases=remote.getByRole('region',{name:'hoothin/UserScripts \u00b7 published releases',exact:true});
      await releases.getByText('Stable',{exact:true}).waitFor();
      await releases.getByText('Prerelease',{exact:true}).waitFor();
      assert.equal(await releases.getByRole('link',{name:'Review v1.0 on GitHub',exact:true}).getAttribute('href'),
        'https://github.com/hoothin/UserScripts/releases/tag/v1.0');
      assert.equal(await releases.getByRole('link',{name:'Review preview/v1.1 on GitHub',exact:true}).getAttribute('href'),
        'https://github.com/hoothin/UserScripts/releases/tag/preview%2Fv1.1');
      assert.equal(await releases.getByRole('link').count(),2);
      assert.doesNotMatch(await releases.textContent(),/asset.zip|not display release-note/);
      assert.equal(releaseRequests,1);
      for(const [fault,error] of [
        ['conflict','GitHub returned conflicting records for the same revision. Retry the history check.'],
        ['calendar','GitHub did not return a verifiable release listing.'],
      ]){
        releaseFault=fault;
        await checkHistoryRefusal({action:releaseAction,region:releases,requestCount:()=>releaseRequests,error});
        assert.equal(await releases.getByRole('link').count(),0);
      }
      releaseFault=null;
      await releaseAction.click();
      await releases.getByRole('link',{name:'Review v1.0 on GitHub',exact:true}).waitFor();
      assert.equal(await releases.getByRole('link').count(),2);
      assert.equal(releaseRequests,4);
      assert.deepEqual(attempts,[]);
      console.log('Workshop GitHub releases: one anonymous metadata request per explicit action, verified links after recovery, no drafts or asset downloads.');
    }
    const gitlabRequests=[];
    await context.route('https://gitlab.com/api/v4/projects?*',async route=>{
      const req=route.request(),url=new URL(req.url());
      assert.equal(req.method(),'GET');
      for(const h of ['cookie','referer','authorization'])assert.equal(req.headers()[h],undefined);
      assert.deepEqual([...url.searchParams],[['search','userscript'],['visibility','public'],['simple','true'],['per_page','12']]);
      gitlabRequests.push(req.url());
      if(process.env.MFGX_GITLAB_CATALOG_LIVE==='1')return route.continue();
      const fixture={id:32,path:'userscripts',path_with_namespace:'library/tools/userscripts',
        web_url:'https://gitlab.com/library/tools/userscripts',visibility:'public',
        namespace:{full_path:'library/tools'},description:'Fixture repository'};
      return route.fulfill({json:[fixture,{...fixture,id:33},
        {...fixture,id:34,web_url:'https://never-load.invalid/source'},{...fixture,id:35,visibility:'private'}]});
    });
    await sourceChoice.selectOption('gitlab');
    const gitlabQuery=remote.getByLabel('GitLab search words',{exact:true});
    await gitlabQuery.fill('userscript');
    assert.deepEqual(gitlabRequests,[],'typing does not send anything');
    await remote.getByRole('button',{name:'Search GitLab',exact:true}).click();
    const repositories=remote.getByRole('link',{name:'Review repository on GitLab',exact:true});
    await repositories.first().waitFor();
    const gitlabLinks=await repositories.evaluateAll(nodes=>nodes.map(node=>[node.href,node.rel]));
    assert.ok(gitlabLinks.length<=12);
    for(const [url,rel] of gitlabLinks){
      assert.match(url,/^https:\/\/gitlab\.com\/(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)+[A-Za-z0-9_][A-Za-z0-9_.-]*$/);
      assert.equal(rel,'noopener noreferrer');
    }
    if(process.env.MFGX_GITLAB_CATALOG_LIVE!=='1'){
      assert.deepEqual(gitlabLinks,[['https://gitlab.com/library/tools/userscripts','noopener noreferrer']]);
      await remote.getByText('Repository license not reported.',{exact:true}).waitFor();
    }
    assert.equal(await remote.getByRole('button',{name:'Check revision history',exact:true}).count(),0);
    assert.equal(gitlabRequests.length,1);
    assert.equal(githubRequests.length,1);assert.equal(catRequests.length,1);
    assert.equal(catalogRequests.length,savedGreasy);
    assert.deepEqual(attempts,[],'GitLab query must not contact source URLs or other providers');
    console.log('Workshop GitLab discovery: one explicit anonymous public project search, canonical subgroup links, no source fetch.');
    const codebergRequests=[];
    await context.route('https://codeberg.org/api/v1/repos/search?*',async route=>{
      const req=route.request(),url=new URL(req.url());
      assert.equal(req.method(),'GET');
      for(const h of ['cookie','referer','authorization'])assert.equal(req.headers()[h],undefined);
      assert.equal(url.searchParams.get('private'),'false');assert.equal(url.searchParams.get('limit'),'12');
      codebergRequests.push(req.url());
      if(url.searchParams.get('q')==='rate limited')return route.fulfill({status:429,body:'retry later'});
      assert.equal(url.searchParams.get('q'),'userscript');
      const row={id:80,full_name:'owner/script',name:'script',owner:{login:'owner'},
        html_url:'https://codeberg.org/owner/script',description:'Public fixture',private:false,internal:false,archived:false};
      return route.fulfill({json:{ok:true,data:[row,{...row,id:81},{...row,id:82,private:true},
        {...row,id:83,html_url:'https://never-load.invalid/code'}]}});
    });
    await sourceChoice.selectOption('codeberg');
    const codebergQuery=remote.getByLabel('Codeberg search words',{exact:true});
    await codebergQuery.fill('userscript');
    assert.deepEqual(codebergRequests,[],'typing does not issue Codeberg requests');
    await remote.getByRole('button',{name:'Search Codeberg',exact:true}).click();
    const cb=remote.getByRole('link',{name:'Review repository on Codeberg',exact:true});
    await cb.waitFor();
    assert.equal(await cb.getAttribute('href'),'https://codeberg.org/owner/script');
    assert.equal(await cb.getAttribute('rel'),'noopener noreferrer');
    assert.equal(await remote.getByRole('link',{name:'Review repository on Codeberg',exact:true}).count(),1);
    const saveCb=remote.getByRole('button',{name:'Save owner/script',exact:true});
    await saveCb.click();
    await page.waitForFunction(()=>document.querySelector('button[data-save-url="https://codeberg.org/owner/script"]')?.getAttribute('aria-pressed')==='true');
    await saveCb.click();
    await page.waitForFunction(()=>document.querySelector('button[data-save-url="https://codeberg.org/owner/script"]')?.getAttribute('aria-pressed')==='false');
    assert.equal(codebergRequests.length,1);
    await codebergQuery.fill('rate limited');
    await remote.getByRole('button',{name:'Search Codeberg',exact:true}).click();
    await remote.getByText('Codeberg is limiting searches. Try again later.',{exact:true}).waitFor();
    assert.equal(codebergRequests.length,2);
    assert.deepEqual(attempts,[],'no repo files or alternate origins may be requested');
    console.log('Workshop Codeberg discovery: explicit anonymous public results, canonical local bookmarks, and visible rate denial without retry.');
    await sourceChoice.selectOption('both');
    await remote.getByText(/^This search sends the submitted words to both Greasy Fork and ScriptCat/).waitFor();
    const bothQuery=remote.getByLabel('Greasy Fork and ScriptCat search words',{exact:true});
    const bothSubmit=remote.getByRole('button',{name:'Search Greasy Fork and ScriptCat',exact:true});
    await bothQuery.fill('YouTube');
    assert.equal(catRequests.length,1);
    assert.equal(catalogRequests.length,savedGreasy);
    await bothSubmit.click();
    await remote.getByText(/^Greasy Fork: 1 public listing. ScriptCat:/).waitFor();
    assert.equal(await remote.getByRole('link',{name:'Review listing on Greasy Fork',exact:true}).count(),1);
    assert.equal(await remote.getByRole('link',{name:'Review listing on ScriptCat',exact:true}).count(),1);
    assert.equal(catRequests.length,2);
    assert.equal(catalogRequests.length,savedGreasy+1);
    await bothQuery.fill('both rate limit');
    assert.equal(await remote.locator('#catalog-remote-rows li').count(),0);
    await bothSubmit.click();
    try{
      await remote.getByText(/Greasy Fork: 1 public listing. Still waiting for ScriptCat/).waitFor({timeout:4500});
      assert.equal(await remote.getByRole('link',{name:'Review listing on Greasy Fork',exact:true}).count(),1);
    }finally{releasePairedFailure();}
    await remote.getByText(/Greasy Fork: 1 public listing. ScriptCat: ScriptCat is limiting searches/).waitFor();
    assert.equal(await remote.getByRole('link',{name:'Review listing on Greasy Fork',exact:true}).count(),1);
    assert.equal(await remote.getByRole('link',{name:'Review listing on ScriptCat',exact:true}).count(),0);
    assert.equal(catRequests.length,3);
    assert.equal(catalogRequests.length,savedGreasy+2);
    assert.equal(githubRequests.length,1);
    assert.deepEqual(attempts,[],'paired search only requests two public listing APIs');
    console.log('Workshop paired catalog: explicit disclosure, one request per provider, provider identities preserved, partial outage keeps results.');
    if(process.env.MFGX_PAIRED_CATALOG_LIVE==='1'){
      await bothQuery.fill('privacy browser');
      await bothSubmit.click();
      await remote.getByText(/^Greasy Fork: [1-9]\d* public listings?. ScriptCat: [1-9]\d* public listings?\./).waitFor({timeout:12500});
      assert.ok(await remote.getByRole('link',{name:'Review listing on Greasy Fork',exact:true}).count()>0);
      assert.ok(await remote.getByRole('link',{name:'Review listing on ScriptCat',exact:true}).count()>0);
      assert.equal(catRequests.length,4);
      assert.equal(catalogRequests.length,savedGreasy+3);
      assert.equal(githubRequests.length,1);
      assert.deepEqual(attempts,[],'paired public APIs must not fetch script bodies or disclose to other hosts');
      console.log('Workshop live paired catalog: both official listing APIs returned results with no extra requests.');
    }

    const federatedRequests=[];
    let releaseFederated;
    const heldFederated=new Promise(resolve=>{releaseFederated=resolve;});
    const sameName='Workshop federation';
    for(const [endpoint,source,key,value,json] of [
      ['https://api.greasyfork.org/en/scripts.json','greasy','q','workshop federation',
        [{id:903,name:sameName,version:'1.0'}]],
      ['https://scriptcat.org/api/v2/scripts','scriptcat','keyword','workshop federation',
        {code:0,data:{list:[{id:903,name:sameName,script:{version:'1.0'}}]}}],
      ['https://api.github.com/search/repositories','github','q','"workshop federation" topic:userscript in:name,description is:public',
        {items:[{id:903,name:'federation',full_name:'workshop/federation',owner:{login:'workshop'},topics:['userscript'],
          html_url:'https://github.com/workshop/federation',private:false,visibility:'public'}]}],
      ['https://gitlab.com/api/v4/projects','gitlab','search','workshop federation',
        [{id:903,path:'federation',path_with_namespace:'workshop/federation',web_url:'https://gitlab.com/workshop/federation',
          visibility:'public',namespace:{full_path:'workshop'}}]],
      ['https://codeberg.org/api/v1/repos/search','codeberg','q','workshop federation',null],
    ]){
      await context.route(url=>(url.origin+url.pathname)===endpoint&&url.searchParams.get(key)===value,async route=>{
        const req=route.request();
        assert.equal(req.method(),'GET');
        for(const h of ['cookie','referer','authorization'])assert.equal(req.headers()[h],undefined);
        federatedRequests.push(source);
        if(source==='codeberg'){await heldFederated;return route.fulfill({status:429,body:'wait'});}
        return route.fulfill({json});
      });
    }
    await sourceChoice.selectOption('all');
    await remote.getByText(/^This search sends the submitted words to Greasy Fork, ScriptCat, GitHub, GitLab, and Codeberg/).waitFor();
    const allQuery=remote.getByLabel('all five catalogs search words',{exact:true});
    const allSubmit=remote.getByRole('button',{name:'Search all five catalogs',exact:true});
    await allQuery.fill('bad:qualifier');
    await allSubmit.click();
    await remote.getByText(/enter 2 to 80 plain search characters/).waitFor();
    assert.deepEqual(federatedRequests,[]);
    assert.deepEqual(attempts,[]);
    await allQuery.fill('workshop federation');
    assert.deepEqual(federatedRequests,[],'typing sends no query');
    await allSubmit.click();
    try{
      await remote.getByText(/Still waiting for Codeberg\.$/).waitFor({timeout:6500});
      const results=remote.locator('#catalog-remote-rows > li');
      assert.equal(await results.count(),4);
      assert.equal(await results.getByText(sameName,{exact:true}).count(),2,'same name, version and numeric ID are not proof of identity');
      assert.equal(await results.getByRole('link',{name:'Review repository on GitHub',exact:true}).getAttribute('href'),
        'https://github.com/workshop/federation');
      assert.equal(await results.getByRole('link',{name:'Review repository on GitLab',exact:true}).getAttribute('href'),
        'https://gitlab.com/workshop/federation');
    }finally{releaseFederated();}
    await remote.getByText(/Codeberg: Codeberg is limiting searches/).waitFor();
    assert.equal(await remote.locator('#catalog-remote-rows > li').count(),4);
    assert.deepEqual(federatedRequests.sort(),['codeberg','github','gitlab','greasy','scriptcat']);
    assert.deepEqual(attempts,[],'federation never opens listings or fetches executable results');
    console.log('Workshop five-catalog discovery: explicit fan-out; four independently attributed groups survived a delayed provider limit; no search on typing or code fetch.');

    const savedLinks=[];
    for(const [value,provider,phrase,requests] of [
      ['github','GitHub','userscripts',githubRequests],['gitlab','GitLab','userscript',gitlabRequests],
    ]){
      const before=requests.length;
      await sourceChoice.selectOption(value);
      await remote.getByLabel(provider+' search words',{exact:true}).fill(phrase);
      await remote.getByRole('button',{name:'Search '+provider,exact:true}).click();
      const first=remote.locator('#catalog-remote-rows > li').first();
      const review=first.getByRole('link',{name:'Review repository on '+provider,exact:true});
      await review.waitFor();
      const title=await first.locator('strong').textContent();
      const action=first.getByRole('button',{name:'Save '+title,exact:true});
      assert.equal(await action.getAttribute('aria-pressed'),'false');
      await action.focus();
      await page.keyboard.press('Space');
      await page.getByText('Saved '+title+'.',{exact:true}).waitFor();
      assert.equal(await action.getAttribute('aria-pressed'),'true');
      assert.equal(requests.length,before+1);
      savedLinks.push([title,await review.getAttribute('href'),provider]);
    }
    const secondTab=await context.newPage();
    await secondTab.goto(prefix+'/workshop.html');
    await secondTab.getByText('Search public scripts',{exact:true}).click();
    await secondTab.getByText('Saved listings',{exact:true}).click();
    const shelf=secondTab.locator('#saved-catalog');
    const liveCounts=[catalogRequests.length,githubRequests.length,gitlabRequests.length,catRequests.length];
    for(const [title,href,provider] of savedLinks){
      const row=shelf.getByRole('link',{name:title,exact:true});
      assert.equal(await row.getAttribute('href'),href);
      assert.equal(await row.getAttribute('rel'),'noopener noreferrer');
      await row.locator('..').getByText(provider,{exact:true}).waitFor();
    }
    const removed=savedLinks[1][0];
    const survivor=savedLinks[0][0];
    const savedFilter=shelf.getByRole('searchbox',{name:'Filter saved listings',exact:true});
    const savedBefore=await secondTab.evaluate(()=>localStorage.getItem('mediaforge.workshop.saved-listings.v1'));
    await savedFilter.fill('GiTLaB');
    await shelf.getByText('1 of 2 saved listings.',{exact:true}).waitFor();
    assert.equal(await shelf.getByRole('link',{name:removed,exact:true}).count(),1);
    assert.equal(await shelf.getByRole('link',{name:survivor,exact:true}).count(),0);
    await savedFilter.fill('not a matching saved listing');
    await shelf.getByText('No saved listings match this filter.',{exact:true}).waitFor();
    assert.equal(await shelf.locator('#saved-catalog-rows > li:visible').count(),0);
    await savedFilter.fill('');
    await shelf.getByText('2 saved listings.',{exact:true}).waitFor();
    assert.equal(await secondTab.evaluate(()=>localStorage.getItem('mediaforge.workshop.saved-listings.v1')),savedBefore);
    const keeper=shelf.getByRole('button',{name:'Remove saved '+survivor,exact:true});
    // Keep the exact keyboard target while another Workshop tab edits the shelf.
    await keeper.focus();
    const remoteToggle=remote.getByRole('button',{name:'Save '+removed,exact:true});
    await remoteToggle.press('Space');
    await shelf.getByText('1 saved listing.',{exact:true}).waitFor();
    assert.equal(await keeper.evaluate(node=>node===document.activeElement),true,'removing a different listing in another tab preserves focus');
    await remoteToggle.press('Space');
    await shelf.getByText('2 saved listings.',{exact:true}).waitFor();
    assert.equal(await keeper.evaluate(node=>node===document.activeElement),true,'prepending a listing in another tab preserves focus');
    await shelf.getByRole('button',{name:'Remove saved '+removed,exact:true}).click();
    await shelf.getByText('Removed '+removed+'. 1 saved listing.',{exact:true}).waitFor();
    const saveAgain=remote.getByRole('button',{name:'Save '+removed,exact:true});
    await page.waitForFunction(title=>[...document.querySelectorAll('[data-save-url]')].some(
      b=>b.getAttribute('aria-label')==='Save '+title&&b.getAttribute('aria-pressed')==='false'),removed);
    assert.equal(await saveAgain.getAttribute('aria-pressed'),'false');
    await page.reload();
    await page.getByText('Search public scripts',{exact:true}).click();
    await page.getByText('Saved listings',{exact:true}).click();
    await page.locator('#saved-catalog').getByRole('link',{name:savedLinks[0][0],exact:true}).waitFor();
    assert.equal(await page.locator('#saved-catalog-rows > li').count(),1);
    assert.deepEqual([catalogRequests.length,githubRequests.length,gitlabRequests.length,catRequests.length],liveCounts);
    assert.deepEqual(attempts,[],'bookmarks never revisit providers, track downloads, or resolve code');
    const add=page.locator('#saved-link-add');
    await add.getByText('Add a listing link',{exact:true}).click();
    const linkName=add.getByLabel('Listing name',{exact:true});
    const linkUrl=add.getByLabel('HTTPS listing link',{exact:true});
    await linkName.fill('OpenUserJS fixture');
    await linkUrl.fill('https://openuserjs.org/install/Example/Not_A_Listing.user.js');
    await linkUrl.press('Enter');
    await add.getByText(/^Use a canonical listing page/).waitFor();
    assert.equal(await linkName.inputValue(),'OpenUserJS fixture');
    const liveOu=process.env.MFGX_OPENUSERJS_LIVE==='1';
    const ouPath=liveOu?'xthexder/Wide_GitHub':'Example/Media_Helper';
    const manual=[
      ['OpenUserJS fixture','https://openuserjs.org/scripts/'+ouPath,'OpenUserJS'],
      ['Gist fixture','https://gist.github.com/example/0123456789abcdef0123456789abcdef','GitHub Gists']
    ];
    const publicCountBefore=await page.locator('#saved-catalog-rows > li').count();
    for(const [name,href,provider] of manual){
      await linkName.fill(name);await linkUrl.fill(href);await linkUrl.press('Enter');
      await add.getByText('Link saved locally. Nothing was opened.',{exact:true}).waitFor();
      const live=shelf.getByRole('link',{name,exact:true});
      await live.waitFor();
      assert.equal(await live.getAttribute('href'),href);
      await live.locator('..').getByText(provider+' - added by you; not verified',{exact:true}).waitFor();
    }
    await linkName.fill('Not an overwrite');await linkUrl.fill(manual[0][1]);await linkUrl.press('Enter');
    await add.getByText('This link is already saved. The original name was kept.',{exact:true}).waitFor();
    assert.equal(await page.locator('#saved-catalog-rows > li').count(),publicCountBefore+2);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.reload();
    await page.getByText('Search public scripts',{exact:true}).click();
    await page.getByText('Saved listings',{exact:true}).click();
    for(const [name,href] of manual){
      const local=page.locator('#saved-catalog').getByRole('link',{name,exact:true});
      assert.equal(await local.getAttribute('href'),href);
      assert.equal(await local.getAttribute('rel'),'noopener noreferrer');
    }
    assert.deepEqual([catalogRequests.length,githubRequests.length,gitlabRequests.length,catRequests.length],liveCounts);
    assert.deepEqual(attempts,[],'pasted links are never requested in the background');
    console.log('Workshop pasted listing links: local OpenUserJS and Gist bookmarks survive reload, invalid installer refused, no network.');
    const ouRequests=[],metaUrl='https://openuserjs.org/meta/'+ouPath+'.meta.json';
    let refused=!liveOu;
    await context.route(metaUrl,async route=>{
      ouRequests.push(route.request().url());
      assert.equal(route.request().method(),'GET');
      assert.equal(route.request().headers().cookie,undefined);
      assert.equal(route.request().headers().referer,undefined);
      if(liveOu)return route.continue();
      if(refused)return route.fulfill({status:429,contentType:'application/json',body:'{}'});
      return route.fulfill({contentType:'application/json',json:{UserScript:{
        name:[{value:'Fixture <metadata>'}],version:[{value:'1.2.3'}],license:[{value:'MIT; https://not-requested.invalid/license'}],
        description:[{value:'Public only'}],downloadURL:[{value:'https://not-requested.invalid/code'}],
      }}});
    });
    const metaRow=page.locator('#saved-catalog-rows > li').filter({has:page.getByRole('link',{name:'OpenUserJS fixture',exact:true})});
    const checkOpenUserJs=metaRow.getByRole('button',{name:'Check OpenUserJS metadata for OpenUserJS fixture',exact:true});
    assert.equal(ouRequests.length,0,'no check before the user asks');
    await checkOpenUserJs.press('Enter');
    if(!liveOu){
      await metaRow.getByText(/OpenUserJS is limiting metadata requests/).waitFor();
      assert.equal(ouRequests.length,1,'no automatic retry');
      refused=false;
      await checkOpenUserJs.press('Enter');
    }
    await metaRow.getByText(liveOu?'Public name: Wide GitHub':'Public name: Fixture <metadata>',{exact:true}).waitFor({timeout:11000});
    await metaRow.getByText(/^Declared version: [0-9]/).waitFor();
    await metaRow.getByText('Declared license: MIT',{exact:true}).waitFor();
    assert.equal(await metaRow.getByRole('link',{name:'OpenUserJS fixture',exact:true}).getAttribute('href'),manual[0][1]);
    assert.doesNotMatch(await metaRow.textContent(),/not-requested[.]invalid/);
    assert.deepEqual(ouRequests,Array(liveOu?1:2).fill(metaUrl),'one exact metadata request per explicit check');
    assert.deepEqual(attempts,[],'no code, resource, or alternate page requested');
    await shelf.getByRole('button',{name:'Remove saved Gist fixture',exact:true}).click();
    await page.locator('#saved-catalog').getByText('2 saved listings.',{exact:true}).waitFor();
    assert.equal(await metaRow.getByText(/^Public name:/).count(),1,'deleting a different listing preserves reviewed metadata');
    assert.equal(ouRequests.length,liveOu?1:2,'unrelated changes never refetch metadata');
    const ownFilter=page.getByRole('searchbox',{name:'Filter saved listings',exact:true});
    await ownFilter.fill('gitHub');
    assert.equal(await metaRow.isVisible(),false);
    await ownFilter.fill('OpenUserJS fixture');
    assert.equal(await metaRow.getByText(/^Public name:/).isVisible(),true);
    assert.equal(ouRequests.length,liveOu?1:2,'filtering never refetches the reviewed metadata');
    console.log('Workshop saved filter: case-insensitive local names and providers, unchanged storage, and review survives hiding.');
    await page.reload();
    await page.getByText('Search public scripts',{exact:true}).click();
    await page.getByText('Saved listings',{exact:true}).click();
    await checkOpenUserJs.waitFor();
    assert.equal(await metaRow.getByText(/^Public name:/).count(),0,'checked metadata does not persist or refetch');
    assert.equal(ouRequests.length,liveOu?1:2);
    console.log('Workshop OpenUserJS metadata: '+(liveOu?'live pinned listing':'exact URL, rate-limited retry')+'; no source download, relabeling, or background request.');
    const backupShelf=page.locator('#saved-catalog-backup');
    await backupShelf.getByText('Back up or restore saved listings',{exact:true}).click();
    await page.getByRole('searchbox',{name:'Filter saved listings',exact:true}).fill('OpenUserJS');
    await page.evaluate(()=>{
      const api=chrome.downloads,download=api.download;
      api.download=options=>{
        api.download=download;
        globalThis.fixtureSavedListFilename=options.filename;
        return download.call(api,options);
      };
    });
    const [shelfBackup]=await Promise.all([
      page.waitForEvent('download'),backupShelf.getByRole('button',{name:'Download saved-listings backup',exact:true}).click(),
    ]);
    await backupShelf.getByText('Saved-listings backup saved. All saved links are included.',{exact:true}).waitFor();
    // Playwright's disposable download behavior may report the blob UUID as the
    // suggested name. Check the requested filename at the real browser API.
    assert.equal(await page.evaluate(()=>globalThis.fixtureSavedListFilename),'mediaforge-saved-listings.json');
    const savedBytes=JSON.parse(await fs.readFile(await shelfBackup.path(),'utf8'));
    const exactShelf=await page.evaluate(()=>JSON.parse(localStorage.getItem('mediaforge.workshop.saved-listings.v1')));
    assert.deepEqual(savedBytes,{format:'mediaforge-saved-listings',version:1,listings:exactShelf});
    assert.equal(exactShelf.length,2,'export includes entries hidden by filters');
    const restoreFile=backupShelf.getByLabel('Review a saved-listings backup',{exact:true});
    const restoreButton=backupShelf.getByRole('button',{name:'Add reviewed listings',exact:true});
    const loadShelf=listings=>restoreFile.setInputFiles({name:'saved.json',mimeType:'application/json',
      buffer:Buffer.from(JSON.stringify({...savedBytes,listings}))});
    await loadShelf([{...exactShelf[0],body:'not portable'}]);
    await backupShelf.getByText(/invalid or repeated listing/).waitFor();
    assert.equal(await restoreButton.isVisible(),false);
    const imported={name:'Imported label',source:'github',url:'https://github.com/workshop/portable-list',manual:true};
    await loadShelf([{...exactShelf[0],name:'Duplicate alternative'},imported]);
    await backupShelf.getByText('2 listings ready to review. Nothing has been added or opened.',{exact:true}).waitFor();
    assert.equal(await backupShelf.locator('#saved-catalog-review a').count(),0);
    assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('mediaforge.workshop.saved-listings.v1'))),exactShelf);
    await restoreButton.press('Enter');
    await backupShelf.getByText('1 added, 1 already saved. Existing names and order kept.',{exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('mediaforge.workshop.saved-listings.v1'))),[...exactShelf,imported]);
    assert.deepEqual(attempts,[],'saved-listing backup and restore produce no provider requests');
    assert.equal(ouRequests.length,liveOu?1:2);
    console.log('Workshop saved-listings portability: verified all local links on disk, excluded extra fields, and exact non-overwriting merge after review.');
    await secondTab.close();
    console.log('Workshop saved listings: keyboard save, exact cross-provider links, reload and cross-tab removal without network.');

  } finally {
    await context?.close();
    await fs.rm(owner,{recursive:true,force:true});
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
