import { test } from "node:test";
import assert from "node:assert/strict";
import { planRotatingDutyWeek, dutyTimeByMember, dutyWindow, useDutyTime, explainDutyDraw, matchesDutyCrew, type DutyWeek } from "../lib/duty-fairness.ts";
import { DEFAULT_SERVICE_SETTINGS, DEFAULT_FAIRNESS_SETTINGS, solveWeeklyDraft, type Candidate, type Role } from "../lib/service.ts";

const dt = (s:string) => new Date(s);
const h=3600000;
const from=dt("2026-03-23T05:00Z");
const next=dt("2026-03-30T04:00Z");
const base = {id:"a",memberId:"vel",role:"COMMANDER"} as const;
const shift = (hours:number) => new Date(+from+hours*h);
const week = (overrides: Partial<DutyWeek> = {}): DutyWeek => ({status:"CONFIRMED",weekStart:from,weekEnd:next,assignments:[base],replacements:[],...overrides});
const replacement = (id:string|null, start:number, stop:number, source="RECURRING", valid=true) => ({assignmentId:"a",replacementMemberId:id,from:shift(start),to:shift(stop),source,valid});
test("12 kalendářních týdnů včetně změny času zachová 06:00 v ČR",()=>{
  assert.equal(dutyWindow(next,DEFAULT_SERVICE_SETTINGS).toISOString(),"2026-01-05T05:00:00.000Z");
  const history=dutyTimeByMember([week()],from,next,next,from);
  assert.equal(history.get("vel")?.total,167*h);
});
test("záskok se odečte původnímu veliteli a připíše náhradníkovi v jeho zastoupené roli",()=>{
  const result=dutyTimeByMember([week({replacements:[replacement("b",6,30)]})],from,next,next,from);
  assert.equal(result.get("vel")?.total,143*h);
  assert.equal(result.get("b")?.byRole.COMMANDER,24*h);
  assert.equal(result.get("b")?.servedPreviousWeek,true);
});
test("ruční záskok přebije automatický a neobsazený interval nedává kredit",()=>{
  const result=dutyTimeByMember([week({replacements:[replacement("b",0,10),replacement("c",2,4,"MANUAL"),replacement(null,5,8,"MANUAL",false)]})],from,shift(10),shift(10),from);
  assert.equal(result.get("vel"),undefined);
  assert.equal(result.get("b")?.total,5*h);
  assert.equal(result.get("c")?.total,2*h);
});
test("budoucnost není odsloužená, starý návrh ani zrušená služba nejsou historií",()=>{
  const result=dutyTimeByMember([week({status:"DRAFT"}),week({status:"CANCELLED"}),week({assignments:[{...base,memberId:"jiny"}]})],shift(2),shift(20),shift(10),from);
  assert.equal(result.get("vel")?.total,0);
  assert.equal(result.get("vel")?.projectedTotal,10*h);
  assert.equal(result.get("jiny")?.total,8*h);
  assert.equal(result.get("jiny")?.projectedTotal,10*h);
});
test("tentýž člověk ve dvou souběžných pozicích nedostane dvojí kredit",()=>{
  const result=dutyTimeByMember([week({assignments:[base,{id:"b",role:"DRIVER",memberId:"vel"}]})],from,next,next,from);
  assert.equal(result.get("vel")?.total,167*h);
});
const candidate=(id:string,role:Role,dt:boolean):Candidate=>({id,name:id,roles:[role],dt,active:true,system:false,reserveOnly:false,medicalExam:dtDate(),medicalValidUntil:dtDate(2028),serviceCount:0,lastService:null});
function dtDate(year=2025){return new Date(Date.UTC(year,1,1));}
test("výběr podle role upřednostní méně odsloužené hodiny; vysvětlení odpovídá uložené sestavě",()=>{
  const start=next,end=dt("2026-04-06T04:00Z");
  const list=useDutyTime([candidate("vel","COMMANDER",true),candidate("jiny","COMMANDER",true),candidate("st","DRIVER",true),candidate("h1","FIREFIGHTER",false),candidate("h2","FIREFIGHTER",false)],[week()],start,start,DEFAULT_SERVICE_SETTINGS);
  const plan=solveWeeklyDraft(list,start,end,1,DEFAULT_FAIRNESS_SETTINGS,()=>0);
  assert.equal(plan.plan?.crew[0].member.id,"jiny");
  const report=explainDutyDraw(plan.plan!.crew,list,start,end,start,DEFAULT_SERVICE_SETTINGS,DEFAULT_FAIRNESS_SETTINGS,2);
  assert.equal(report.rows[0].roleHours,0);
  assert.equal(report.rows[0].eligibleCount,2);
  const saved=report.rows.map(row=>({memberId:row.memberId,role:row.role}));
  assert.equal(matchesDutyCrew(report,saved),true);
  assert.equal(matchesDutyCrew(report,saved.map(row=>({...row,memberId:"other"}))),false);
});

test("opravdová hlavní služba se počítá v plném rozsahu; záskok neovlivní historii ani plán",()=>{
  const first=week({replacements:[replacement("b",0,160),replacement(null,160,167,"MANUAL",false)]});
  const baseCandidates=[candidate("vel","COMMANDER",true),candidate("b","COMMANDER",true)];
  const result=useDutyTime(baseCandidates,[first],next,shift(48),DEFAULT_SERVICE_SETTINGS,"primary");
  assert.equal(result[0].roleServiceCount?.COMMANDER,48*h);
  assert.equal(result[0].plannedRoleTime?.COMMANDER,119*h);
  assert.equal(result[0].servedPreviousWeek,true);
  assert.equal(result[1].serviceCount,0);
  assert.equal(result[1].plannedServiceTime,0);
  assert.equal(result[1].servedPreviousWeek,false);
  assert.equal(result[1].lastService,null);
});

test("po týdnu v záskoku může strojník dostat hlavní službu, i když původní strojník měl záskok na celou dobu",()=>{
  const end=dt("2026-04-06T04:00Z");
  const history=week({assignments:[{...base,memberId:"a",role:"DRIVER"}],replacements:[replacement("b",0,167)]});
  const members=[candidate("a","DRIVER",true),candidate("b","DRIVER",true),candidate("c","COMMANDER",true),candidate("h1","FIREFIGHTER",false),candidate("h2","FIREFIGHTER",false)];
  const later=dt("2026-04-13T04:00Z");
  const noise=week({weekStart:next,weekEnd:end,assignments:[],replacements:[]});
  const result=planRotatingDutyWeek(members,[history,noise],{start:end,end:later},end,DEFAULT_SERVICE_SETTINGS,DEFAULT_FAIRNESS_SETTINGS,()=>0);
  assert.equal(result.plan?.crew.find(item=>item.role==="DRIVER")?.member.id,"b");
  assert.equal(result.explanation?.basis,"primary");
  assert.equal(result.explanation?.rows.find(item=>item.role==="DRIVER")?.roleHours,0);
});

test("14./21./28. 12.: třetí oprávněný strojník dostane hlavní funkci místo opakování po týdnu pauzy",()=>{
  const roster=(day:number,memberId:string,status="CONFIRMED"):DutyWeek=>({
    status,weekStart:new Date(Date.UTC(2026,11,day,5)),weekEnd:new Date(Date.UTC(2026,11,day+7,5)),
    assignments:[{id:"s",role:"DRIVER",memberId}],replacements:[],
  });
  const start=new Date("2026-12-28T05:00Z");
  const end=new Date("2027-01-04T05:00Z");
  const older=roster(7,"third");
  const history=[older,roster(14,"first"),roster(21,"second")];
  const base=[candidate("first","DRIVER",true),candidate("second","DRIVER",true),candidate("third","DRIVER",true),candidate("v","COMMANDER",true),candidate("h1","FIREFIGHTER",false),candidate("h2","FIREFIGHTER",false)];
  const plan=(members:Candidate[],historyToUse=history)=>planRotatingDutyWeek(members,historyToUse,{start,end},new Date("2026-12-10T12:00Z"),DEFAULT_SERVICE_SETTINGS,DEFAULT_FAIRNESS_SETTINGS,()=>0);
  assert.equal(plan(base).plan?.crew.find(item=>item.role==="DRIVER")?.member.id,"third");
  const fallback=plan(base.map(c=>c.id==="third"?{...c,roles:["FIREFIGHTER"]}:c));
  assert.equal(fallback.plan?.crew.find(item=>item.role==="DRIVER")?.member.id,"first");
  assert.deepEqual(fallback.explanation?.secondWeekRoleRepeats,[{role:"DRIVER",weeks:1}]);
  assert.equal(plan(base,[older,roster(14,"first","CANCELLED"),roster(21,"second")]).plan?.crew.find(item=>item.role==="DRIVER")?.member.id,"first");
});
