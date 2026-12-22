import test from "node:test";
import assert from "node:assert/strict";
import { Decimal } from "decimal.js";
import { priceCni, cniCustomerAmounts } from "../server/commercial/cni-policy.js";
test("C&I quantity pricing preserves inclusive total in both presentations", () => {
  for (const quantity of [1,3,1000]) {
    const a=priceCni({ quantity, taxRate:"18", presentation:"Inclusive" });
    const b=priceCni({ quantity, taxRate:"18", presentation:"Separate" });
    assert.equal(a.payable,new Decimal("16500000").mul(quantity).toFixed(2));
    assert.equal(a.unitPayable,"16500000.00");
    assert.equal(a.payable,b.payable);
    assert.equal(new Decimal(b.beforeTax).plus(b.tax).toFixed(2),b.payable);
    assert.deepEqual(cniCustomerAmounts(a),{payable:a.payable});
    assert.equal(a.requiresDiscountApproval,false);
  }
});
test("C&I discounts require approval; a price below the per-cabinet minimum is marked for Management", () => {
  const atFloor=priceCni({quantity:2,discount:"2000000",taxRate:"18",presentation:"Separate"});
  assert.equal(atFloor.payable,"31000000.00");
  assert.equal(atFloor.requiresDiscountApproval,true);
  assert.equal("belowMinimumPrice" in atFloor,false);
  // Owner request, 22 December 2026: below the minimum is allowed, but marked so only Management can approve it.
  const below=priceCni({quantity:2,discount:"2000000.01",taxRate:"18",presentation:"Inclusive"});
  assert.deepEqual([below.payable,below.belowMinimumPrice,below.requiresDiscountApproval],["30999999.99",true,true]);
  for(const discount of ["33000000","33000000.01"])assert.throws(()=>priceCni({quantity:2,discount,taxRate:"18",presentation:"Inclusive"}),/less than the cabinet price/);
  for (const quantity of [0,-1,1.5,1001]) assert.throws(()=>priceCni({quantity,taxRate:"18",presentation:"Inclusive"}));
  assert.throws(()=>priceCni({quantity:1,discount:"-1",taxRate:"18",presentation:"Inclusive"}));
  assert.throws(()=>priceCni({quantity:1,unitPayable:"1",taxRate:"18",presentation:"Inclusive"}));
});

import { snapshotCniCost, reviewCni } from "../server/commercial/cni-costing.js";
const savedAt1725={unitPayable:"17250000.00",policyVersion:"CNI-2-STANDARD-DISCOUNT"};
test("A proposal saved at the old price keeps it when re-priced with a new discount",()=>{
  const p=priceCni({quantity:2,discount:"500000",taxRate:"18",presentation:"Separate"},savedAt1725);
  assert.equal(p.unitPayable,"17250000.00");
  assert.equal(p.policyVersion,"CNI-2-STANDARD-DISCOUNT");
  assert.equal(p.standardPayable,"34500000.00");
  assert.equal(p.payable,"34000000.00");
  // Same minimum price (GST included) applies to old and new proposals.
  assert.equal(priceCni({quantity:2,discount:"3500000",taxRate:"18",presentation:"Inclusive"},savedAt1725).payable,"31000000.00");
  assert.equal(priceCni({quantity:2,discount:"3500000.01",taxRate:"18",presentation:"Inclusive"},savedAt1725).belowMinimumPrice,true);
  // A new proposal (or a revision Coordination saves) uses the new standard price.
  const fresh=priceCni({quantity:1,taxRate:"18",presentation:"Inclusive"});
  assert.equal(fresh.unitPayable,"16500000.00");
  assert.notEqual(fresh.policyVersion,"CNI-2-STANDARD-DISCOUNT");
  assert.equal(priceCni({quantity:1,discount:"1000000",taxRate:"18",presentation:"Inclusive"}).payable,"15500000.00");
  assert.equal(priceCni({quantity:1,discount:"1000000.01",taxRate:"18",presentation:"Inclusive"}).belowMinimumPrice,true);
});
test("Management review of an old-price proposal keeps the saved price",()=>{
  const p=priceCni({quantity:1,taxRate:"18",presentation:"Inclusive"},savedAt1725);
  const r=reviewCni(p,snapshotCniCost(1),{discount:"250000"});
  assert.equal(r.proposed.payable,"17000000.00");
  assert.equal(r.recommendedDiscount,"250000.00");
});
test("C&I internal pre-GST cost and cost-based target markup reconcile",()=>{
 const p=priceCni({quantity:1,taxRate:"18",presentation:"Inclusive"},savedAt1725);
 const r=reviewCni(p,snapshotCniCost(1),{targetMarkup:"30"});
 assert.equal(r.original.cost,"11000000.00");assert.equal(r.original.profit,"3618644.07");
 assert.equal(r.proposed.profit,"3300000.00");assert.equal(r.proposed.markup,"30.00");
 assert.equal(r.proposed.payable,"16874000.00");assert.equal(r.recommendedDiscount,"376000.00");
 // Management may go below the minimum price (22 December 2026).
 assert.equal(reviewCni(p,snapshotCniCost(1),{targetMarkup:"15"}).proposed.payable,"14927000.00");
 assert.throws(()=>reviewCni(p,snapshotCniCost(1),{targetMarkup:"99"}));
});
test("Target markup on a new 16.5M proposal",()=>{
 const p=priceCni({quantity:1,taxRate:"18",presentation:"Inclusive"});
 const r=reviewCni(p,snapshotCniCost(1),{targetMarkup:"25"});
 assert.equal(r.original.profit,"2983050.85");
 assert.equal(r.proposed.payable,"16225000.00");assert.equal(r.recommendedDiscount,"275000.00");
 assert.equal(r.proposed.markup,"25.00");
 assert.throws(()=>reviewCni(p,snapshotCniCost(1),{targetMarkup:"30"}));
});
// CNI-4 (user, approved by Abu Bakar, 17 Dec 2026).
test("CNI-4: no 5% gross-up, optional 600,000 per cabinet Management-approved discount, minimum message",()=>{
 const plain=priceCni({quantity:2,taxRate:"18",presentation:"Separate"});
 assert.equal(plain.policyVersion,"CNI-4-STANDARD-16.5M");
 assert.equal(plain.displayedOffer,"33000000.00");assert.equal("standardDiscount" in plain,false);assert.equal(plain.breakup,"No Breakup");
 const ticked=priceCni({quantity:2,discount:"100000",taxRate:"18",presentation:"Separate",addManagementDiscount:true,breakup:"Full Breakup"});
 assert.deepEqual([ticked.managementDiscount,ticked.discount,ticked.specialDiscount,ticked.payable,ticked.breakup,ticked.addManagementDiscount],["1200000.00","100000.00","1300000.00","31700000.00","Full Breakup",true]);
 assert.equal(ticked.requiresDiscountApproval,true);
 assert.equal(priceCni({quantity:1,taxRate:"18",presentation:"Inclusive",addManagementDiscount:true}).requiresDiscountApproval,false);
 assert.equal(priceCni({quantity:1,discount:"400000",taxRate:"18",presentation:"Inclusive",addManagementDiscount:true}).payable,"15500000.00");
 assert.equal(priceCni({quantity:1,discount:"400000.01",taxRate:"18",presentation:"Inclusive",addManagementDiscount:true}).belowMinimumPrice,true);
 // A proposal saved under CNI-3 keeps its gross-up, and the tick box adds nothing to it.
 const old=priceCni({quantity:1,taxRate:"18",presentation:"Inclusive",addManagementDiscount:true},{unitPayable:"16500000.00",policyVersion:"CNI-3-STANDARD-16.5M"});
 assert.deepEqual([old.standardDiscount,old.displayedOffer,old.payable],["825000.00","17325000.00","16500000.00"]);
 // Target markup counts the Management-approved discount as part of the reduction.
 const r=reviewCni(priceCni({quantity:1,taxRate:"18",presentation:"Inclusive",addManagementDiscount:true}),snapshotCniCost(1),{targetMarkup:"20"});
 assert.equal(r.proposed.payable,"15576000.00");assert.equal(r.recommendedDiscount,"324000.00");
});
