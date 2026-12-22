import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';

// Owner request, 22 December 2026: one Back button, top left, on every page; previews zoom with − and + only.
const screens=readdirSync('web',{recursive:true,encoding:'utf8'}).filter(file=>file.endsWith('.tsx')).map(file=>({file,text:readFileSync(join('web',file),'utf8')}));
const found=(pattern:RegExp)=>screens.filter(screen=>pattern.test(screen.text)).map(screen=>screen.file.replaceAll('\\','/'));

test('no screen has a second Back button of its own',()=>{
 // The sign-in pages are outside the portal and have no top Back button.
 assert.deepEqual(found(/>\s*(?:←\s*)?Back(?: to (?!\{STAGE_LABELS)[^<]*)?\s*<\/[Bb]utton>/).filter(file=>file!=='pages/AccountLink.tsx'),[]);
});
test('document previews have no Fit width button and no worded zoom buttons',()=>{
 assert.deepEqual(found(/Fit width|>\s*Zoom (?:in|out)\s*</),[]);
});
