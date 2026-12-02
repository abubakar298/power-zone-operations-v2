import {test} from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {TaskDocumentNumber} from '../web/components/DocumentListDetails.js';

const line=(record:any)=>renderToStaticMarkup(React.createElement(TaskDocumentNumber,{record}));

test('Coordination task rows show the IPO number once issued, otherwise the quotation number, under the site',()=>{
 assert.equal(line({data:{ipoNumber:'CHP-365'},quotation:{number:'QT-74-R1'}}),'<br/>CHP-365','an issued site shows its IPO number, not the quotation');
 assert.equal(line({data:{},quotation:{number:'QT-83-R1'}}),'<br/>QT-83-R1','before the IPO, the quotation number');
 assert.equal(line({data:{ipoNumber:'CHP-365',ipoRevisionPending:true}}),'<br/>CHP-365 · IPO revision with Management');
 assert.equal(line({data:{}}),'','nothing when there is no document yet');
});
