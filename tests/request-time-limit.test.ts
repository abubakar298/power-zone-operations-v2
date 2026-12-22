import assert from 'node:assert/strict';
import test from 'node:test';
import {requestTimeLimit} from '../web/api.js';
import {knownFileType,withKnownType} from '../web/ui/known-file-type.js';

// Users' report, 22 Dec 2026: a normal phone photo on slow mobile data was cancelled by the app after 30 seconds.
test('a large upload gets the time slow mobile data needs; ordinary requests keep 30 seconds',()=>{
 assert.equal(requestTimeLimit(0),30_000);
 assert.equal(requestTimeLimit(256*1024),30_000);
 const photo=Math.ceil(3.6e6*4/3); // a 3.6 MB photo as it is sent
 const secondsAtOneMegabit=photo/125_000;
 assert.ok(requestTimeLimit(photo)/1000>secondsAtOneMegabit*2);
 // Never longer than the server itself waits for a request.
 assert.equal(requestTimeLimit(35*1024*1024),300_000);
});

test('a file Android hands over without its type gets it from its name, content untouched',async()=>{
 assert.equal(knownFileType({name:'IMG_20261222.JPG',type:''}),'image/jpeg');
 assert.equal(knownFileType({name:'20261222_101500.heic',type:''}),'image/heic');
 assert.equal(knownFileType({name:'signed DO.pdf',type:'application/octet-stream'}),'application/pdf');
 assert.equal(knownFileType({name:'photo.jpg',type:'image/jpg'}),'image/jpeg');
 assert.equal(knownFileType({name:'photo.png',type:'image/png'}),'image/png');
 assert.equal(knownFileType({name:'notes.docx',type:''}),'');
 const file=new File(['same bytes'],'a.pdf',{type:'',lastModified:5}),known=withKnownType(file);
 assert.deepEqual([known.type,known.name,known.lastModified,await known.text()],['application/pdf','a.pdf',5,'same bytes']);
 const png=new File(['x'],'b.png',{type:'image/png'});assert.equal(withKnownType(png),png);
});
