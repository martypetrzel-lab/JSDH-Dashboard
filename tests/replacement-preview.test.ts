import { test } from "node:test";
import assert from "node:assert/strict";
import { previewReplacement } from "../lib/replacement-preview.ts";
import type { Candidate, Role } from "../lib/service.ts";

const from = new Date("2026-12-14T05:00Z");
const at = (hours:number)=>new Date(+from+hours*3600000);
const member=(id:string,role:Role,dt:boolean):Candidate=>({id,name:id,roles:[role],dt,active:true,system:false,reserveOnly:false,medicalExam:new Date("2025-01-01"),medicalValidUntil:new Date("2028-01-01"),serviceCount:0,lastService:null});
const roster=[member("C","COMMANDER",true),member("D","DRIVER",true),member("F1","FIREFIGHTER",false),member("F2","FIREFIGHTER",false),member("E","COMMANDER",true),member("N","COMMANDER",false),member("R","DRIVER",false)];
const positions=roster.slice(0,4).map(x=>({id:x.id,memberId:x.id,role:x.roles[0]}));
test("bez přelosování jedno místo, platné role a dvě DT",()=>{
  const result=previewReplacement(positions,[],roster,"C","E",from,at(24),1);
  assert.equal(result.eligible,true); assert.equal(result.minDt,2); assert.equal(result.warning,null);
});
test("jeden nositel DT znamená viditelné upozornění jen v rámci nastaveného minima",()=>{
  const soft=previewReplacement(positions,[],roster,"C","N",from,at(24),1);
  assert.equal(soft.eligible,true); assert.match(soft.warning!,/1\/2/);
  assert.equal(previewReplacement(positions,[],roster,"C","N",from,at(24),2).eligible,false);
});
test("překrývající se výměna strojníka sníží DT, změna snímku vyžaduje nový náhled",()=>{
  const old=previewReplacement(positions,[],roster,"C","N",from,at(24),1);
  const overrides=[{assignmentId:"D",replacementMemberId:"R",from:at(6),to:at(12),valid:true,source:"MANUAL"}];
  const next=previewReplacement(positions,overrides,roster,"C","N",from,at(24),1);
  assert.equal(next.rolesCovered,true); assert.equal(next.minDt,0); assert.equal(next.eligible,false); assert.notEqual(old.token,next.token);
});
test("povinnou funkci nelze v náhledu obejít",()=>{
  const result=previewReplacement(positions,[],roster,"C","F1",from,at(24),1);
  assert.equal(result.eligible,false); assert.match(result.problems.join(" "),/velitel/);
});
