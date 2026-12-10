import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDutyPeriodReport, dutyPeriodMetrics, dutyReportPeriod, periodObligations } from "../lib/duty-period-report.ts";
import type { Role } from "../lib/service.ts";

const h=3600000,d=(x:string)=>new Date(x);
const crew=(["COMMANDER","DRIVER","FIREFIGHTER","FIREFIGHTER"] as Role[]).map((role,i)=>({id:String(i),memberId:"c"+i,role,dtSnapshot:i<2}));
const start=d("2026-12-28T05:00Z"), end=d("2027-01-04T05:00Z"), now=d("2027-01-05T05:00Z");
const base={status:"CONFIRMED",weekStart:start,weekEnd:end,assignments:crew,replacements:[]};
test("rozpis přes Nový rok rozdělí hodiny podle české půlnoci",()=>{
  const jan=dutyReportPeriod(2027,1);
  assert.equal(jan.from.toISOString(),"2026-12-31T23:00:00.000Z");
  const result=dutyPeriodMetrics([base],jan.from,jan.to,now);
  assert.equal(result.confirmed,0);
  assert.equal(result.observed,78*h);
  assert.equal(result.complete,78*h);
  assert.equal(result.roleHours.COMMANDER.get("c0"),78*h);
  assert.equal(result.participants,4);
});
test("neobsazená role, souběžné záskoky a budoucnost nejsou pokryté",()=>{
  const jan=dutyReportPeriod(2027,1);
  const a={id:"reg",assignmentId:"0",replacementMemberId:"alt",from:jan.from,to:d("2027-01-02T03:00Z"),source:"RECURRING",valid:true,replacementMember:{dt:true}};
  const b={id:"manual",assignmentId:"0",replacementMemberId:null,from:d("2027-01-01T00:00Z"),to:d("2027-01-01T01:00Z"),source:"MANUAL",valid:false,replacementMember:null};
  const result=dutyPeriodMetrics([{...base,replacements:[a,b]},{...base,status:"DRAFT"}],jan.from,jan.to,d("2027-01-01T02:00Z"));
  assert.equal(result.observed,3*h);
  assert.equal(result.requiredRoleGap,h);
  assert.equal(result.complete,2*h);
  assert.equal(result.twoDt,2*h);
  assert.equal(result.replaced,2*h);
  assert.equal(result.replacements,1);
  assert.equal(result.roleHours.COMMANDER.get("alt"),2*h);
});
test("měsíční povinnosti nepoužijí budoucí záznamy ani později založené členy",()=>{
  const result=periodObligations([{id:"a",createdAt:d("2025-01-01"),dt:true,canDrive:true},{id:"b",createdAt:d("2027-02-01"),dt:true,canDrive:true}],
    [{memberId:"a",date:d("2026-11-07")},{memberId:"a",date:d("2027-01-28")}],
    [{memberId:"a",date:d("2026-12-15")},{memberId:"a",date:d("2027-01-27")}],d("2027-01-15T12:00Z"));
  assert.deepEqual(result,{dtTotal:1,dtDone:1,driverTotal:1,driverDone:0,nextDt:"2027-02-07"});
});
test("prázdný archiv, otevřený měsíc a budoucí rok nevydávají chybějící údaje za pokrytí",()=>{
  const open=buildDutyPeriodReport(2027,1,now,[]);
  assert.equal(open.status,"partial"); assert.match(open.text,/Pokrytí nelze/); assert.doesNotMatch(open.text,/100 %|0 %/);
  const future=buildDutyPeriodReport(2028,0,now,[]);
  assert.equal(future.status,"future"); assert.match(future.text,/ještě nezačalo/);
  const annual=buildDutyPeriodReport(2027,0,d("2028-01-02T00:00Z"),[base]);
  assert.match(annual.text,/ROČNÍ SOUHRN/);assert.match(annual.text,/Velitelé: 78 h/);assert.match(annual.text,/100 %/);
});
