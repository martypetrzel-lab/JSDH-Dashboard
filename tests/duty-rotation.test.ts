import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SERVICE_SETTINGS,DEFAULT_FAIRNESS_SETTINGS,repeatsAdjacentCrew,solveWeeklyDraft,type Role,type Candidate } from "../lib/service.ts";
import { dutyAdjacentCrews,draftDutyWeek,planRotatingDutyWeek,type DutyWeek } from "../lib/duty-fairness.ts";
const rules=DEFAULT_SERVICE_SETTINGS,fair=DEFAULT_FAIRNESS_SETTINGS;
const start=new Date("2026-03-30T04:00Z"),end=new Date("2026-04-06T04:00Z"),before=new Date("2026-03-23T05:00Z");
const roles=["COMMANDER","DRIVER","FIREFIGHTER","FIREFIGHTER"] as const;
const person=(id:string,role:Role,dt:boolean,serviceCount=0):Candidate=>({id,name:id,roles:[role],dt,active:true,system:false,reserveOnly:false,medicalExam:new Date("2025-01-01"),medicalValidUntil:new Date("2028-01-01"),serviceCount,lastService:null});
const old=roles.map((role,i)=>person("old"+i,role,i<2));
const fresh=roles.map((role,i)=>person("new"+i,role,i<2,1000));
const prev=old.map(p=>p.id),next=fresh.map(p=>p.id);
const fixture:DutyWeek={status:"CONFIRMED",weekStart:before,weekEnd:start,assignments:old.map(p=>({id:p.id,memberId:p.id,role:p.roles[0]})),replacements:[]};
test("pokud to jde se stejnou DT, vystřídá celou čtveřici i když měla méně hodin",()=>{
  const solved=solveWeeklyDraft([...old,...fresh],start,end,1,fair,()=>0,{previous:prev});
  assert.equal(solved.coverageDt,2);
  assert.equal(solved.repeatedMembers,0);
  assert.deepEqual(new Set(solved.plan?.crew.map(x=>x.member.id)),new Set(next));
});
test("ponechá jen nezbytné opakování a z možných nových členů vybere s menším zatížením",()=>{
  const freshA=person("busy","FIREFIGHTER",false,20);
  const sol=solveWeeklyDraft([...old,fresh[2],freshA],start,end,1,fair,()=>0.5,{previous:prev});
  assert.equal(sol.repeatedMembers,2);
  const limited=solveWeeklyDraft([...old,freshA,person("light","FIREFIGHTER",false,4)],start,end,1,fair,()=>0,{previous:prev,next:["old0","old1","busy","light"]});
  assert.equal(limited.repeatedMembers,3);
  assert.ok(limited.plan?.crew.some(item=>item.member.id==="light"));
  assert.ok(!limited.plan?.crew.some(item=>item.member.id==="busy"));
});
test("stejná čtveřice je blokovaná i při přehození pozic, také s následujícím týdnem",()=>{
  assert.equal(repeatsAdjacentCrew(prev.toReversed(),{next:prev}),true);
  const blocked=solveWeeklyDraft(old,start,end,1,fair,()=>0,{previous:prev});
  assert.equal(blocked.plan,null);assert.equal(blocked.rotationBlocked,true);
  const absentRole=solveWeeklyDraft(old.slice(1),start,end,1,fair,()=>0,{previous:prev});
  assert.equal(absentRole.rotationBlocked,false);
});
test("různá čtveřice s jedním DT je jen návrh, velitel a strojník zůstanou",()=>{
  const solution=solveWeeklyDraft([...old,person("otherdriver","DRIVER",false)],start,end,1,fair,()=>0,{previous:prev});
  assert.equal(solution.repeatedMembers,3);assert.equal(solution.coverageDt,1);assert.match(solution.dtWarning!,/1\/2/);
  assert.deepEqual(solution.plan?.crew.map(x=>x.role),roles);
});
test("pražský sousední týden funguje přes letní čas a při postupném měsíčním losování",()=>{
  const adjacent=dutyAdjacentCrews([fixture],start,rules);
  assert.deepEqual(adjacent.previous,prev);
  const first=planRotatingDutyWeek([...old,...fresh],[fixture],{start,end},start,rules,fair,()=>0);
  assert.deepEqual(new Set(first.plan?.crew.map(x=>x.member.id)),new Set(next));
  const following={start:end,end:new Date("2026-04-13T04:00Z")};
  const second=planRotatingDutyWeek([...old,...fresh],[fixture,draftDutyWeek({start,end},first.plan!)],following,start,rules,fair,()=>0);
  assert.deepEqual(new Set(second.plan?.crew.map(x=>x.member.id)),new Set(prev));
  assert.equal(second.explanation?.repeatedMembers,0);
});
