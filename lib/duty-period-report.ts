import { addCalendarMonths, activityDateValue, parseActivityDate, pragueMonth } from "./conditioning.ts";
import { fromLocalDateTimeInput, type Role } from "./service.ts";

type ReportWeek = {
  status:string; weekStart:Date; weekEnd:Date;
  assignments:{id:string;memberId:string;role:Role;dtSnapshot:boolean}[];
  replacements:{id:string;assignmentId:string;replacementMemberId:string|null;from:Date;to:Date;valid:boolean;source:string;replacementMember:{dt:boolean}|null}[];
};
type ActivityRecord={memberId:string;date:Date};
type RosterMember={id:string;createdAt:Date;dt:boolean;canDrive:boolean};
const TZ="Europe/Prague", HOUR=3600000;
const labels={COMMANDER:"Velitelé",DRIVER:"Strojníci",FIREFIGHTER:"Hasiči"} as const;
const hours=new Intl.NumberFormat("cs-CZ",{maximumFractionDigits:1});
const dates=new Intl.DateTimeFormat("cs-CZ",{timeZone:TZ,dateStyle:"medium"});
const yearMonth=(year:number,month:number)=>`${year}-${String(month).padStart(2,"0")}`;
export const pragueReportDay=(date:Date)=>new Intl.DateTimeFormat("sv-SE",{timeZone:TZ,year:"numeric",month:"2-digit",day:"2-digit"}).format(date);

export function dutyReportPeriod(year:number,month:number) {
  const opening=yearMonth(year,month||1);
  const lastYear=month && month<12 ? year : year+1;
  const lastMonth=month && month<12 ? month+1 : 1;
  return {from:fromLocalDateTimeInput(opening+"-01T00:00",TZ)!,to:fromLocalDateTimeInput(yearMonth(lastYear,lastMonth)+"-01T00:00",TZ)!};
}

export function dutyPeriodMetrics(weeks:ReportWeek[],from:Date,to:Date,now:Date) {
  const cutoff=Math.min(+to,+now), validReplacements=new Set<string>(), participants=new Set<string>();
  const roleHours:Record<Role,Map<string,number>>={COMMANDER:new Map(),DRIVER:new Map(),FIREFIGHTER:new Map()};
  let observed=0,complete=0,twoDt=0,replaced=0,belowDt=0,requiredRoleGap=0,confirmed=0;
  let countedUntil=+from;
  for (const week of [...weeks].sort((a,b)=>+a.weekStart-+b.weekStart)) {
    if (week.status!=="CONFIRMED") continue;
    const start=Math.max(+from,+week.weekStart,countedUntil),end=Math.min(cutoff,+week.weekEnd);
    if(start>=end) continue;
    if(+week.weekStart>=+from && +week.weekStart<cutoff) confirmed++;
    countedUntil=end;
    const intersections=week.replacements.filter(row=>+row.from<end && +row.to>start);
    const points=[...new Set([start,end,...intersections.flatMap(row=>[Math.max(+row.from,start),Math.min(+row.to,end)])])].sort((a,b)=>a-b);
    for(let i=0;i<points.length-1;i++){
      const point=points[i],span=points[i+1]-point;
      const used=new Set<string>(),filled={COMMANDER:0,DRIVER:0,FIREFIGHTER:0};
      let dt=0;
      observed+=span;
      for(const slot of [...week.assignments].sort((a,b)=>Object.keys(labels).indexOf(a.role)-Object.keys(labels).indexOf(b.role))) {
        const override=intersections.filter(row=>row.assignmentId===slot.id && +row.from<=point && +row.to>point)
          .sort((a,b)=>Number(b.source==="MANUAL")-Number(a.source==="MANUAL")||+b.from-+a.from||a.id.localeCompare(b.id))[0];
        const id=override?(override.valid?override.replacementMemberId:null):slot.memberId;
        if(!id||used.has(id))continue;
        used.add(id);participants.add(id);filled[slot.role]++;
        roleHours[slot.role].set(id,(roleHours[slot.role].get(id)??0)+span);
        if(override?(override.replacementMember?.dt??false):slot.dtSnapshot)dt++;
        if(override){validReplacements.add(override.id);replaced+=span;}
      }
      if(used.size===4 && filled.COMMANDER===1 && filled.DRIVER===1 && filled.FIREFIGHTER===2)complete+=span;
      if(filled.COMMANDER!==1||filled.DRIVER!==1)requiredRoleGap+=span;
      if(dt>=2)twoDt+=span;else belowDt+=span;
    }
  }
  return {confirmed,observed,complete,twoDt,replaced,belowDt,requiredRoleGap,replacements:validReplacements.size,participants:participants.size,roleHours};
}

export function periodObligations(members:RosterMember[],dtRecords:ActivityRecord[],drives:ActivityRecord[],asOf:Date) {
  const day=pragueReportDay(asOf), {year,month}=pragueMonth(asOf),prefix=yearMonth(year,month);
  const last=new Map<string,string>(),seenDrives=new Set<string>();
  for(const item of dtRecords){
    const value=activityDateValue(item.date);
    if(value<=day && value>(last.get(item.memberId)??""))last.set(item.memberId,value);
  }
  for(const item of drives){
    const value=activityDateValue(item.date);
    if(value.startsWith(prefix) && value<=day)seenDrives.add(item.memberId);
  }
  const eligible=members.filter(member=>pragueReportDay(member.createdAt)<=day);
  const dt=eligible.filter(m=>m.dt),drivers=eligible.filter(m=>m.canDrive);
  const due=dt.flatMap(m=>{const value=last.get(m.id);return value?[activityDateValue(addCalendarMonths(parseActivityDate(value),3))]:[];});
  const valid=due.filter(value=>value>=day).sort();
  return {dtTotal:dt.length,dtDone:valid.length,driverTotal:drivers.length,driverDone:drivers.filter(m=>seenDrives.has(m.id)).length,nextDt:valid[0]??null};
}

export function buildDutyPeriodReport(year:number,month:number,now:Date,weeks:ReportWeek[],obligations?:ReturnType<typeof periodObligations>) {
  const {from,to}=dutyReportPeriod(year,month);
  const period=month?new Intl.DateTimeFormat("cs-CZ",{timeZone:TZ,month:"long",year:"numeric"}).format(from):String(year);
  const title=`📊 *JSDH NEHVIZDY | ${month?"MĚSÍČNÍ":"ROČNÍ"} SOUHRN*\n${period}`;
  if(now<=from)return {text:`${title}\n\nObdobí ještě nezačalo. Zatím není co vykázat.`, status:"future" as const};
  const cut=new Date(Math.min(+to-1,+now));
  const result=dutyPeriodMetrics(weeks,from,to,now);
  const pct=(v:number)=>`${hours.format(v/result.observed*100)} %`;
  const dur=(v:number)=>`${hours.format(v/HOUR)} h`;
  const lines=[title,...(now<to?[`Rozpracované období, stav k ${dates.format(cut)}.`]:[]),""];
  if(result.observed===0)lines.push("V evidenci nejsou potvrzené služby zasahující do tohoto období. Pokrytí nelze vyhodnotit.");
  else {
    lines.push(`🚒 *Služby:* ${result.confirmed} potvrzených rozpisů zahájených v období; ${result.participants} zapojených členů.`,
      `🔁 *Záskoky:* ${result.replacements} evidovaných záskoků, ${dur(result.replaced)} součtem.`,
      `👥 *Pokrytí:* sestava 3+1 po ${pct(result.complete)} z ${dur(result.observed)} evidovaného času. Bez velitele nebo strojníka: ${dur(result.requiredRoleGap)}.`,
      `🫁 *DT:* nejméně dva nositelé po ${pct(result.twoDt)} evidovaného času; pod cílem ${dur(result.belowDt)}.`);
    if(!month){
      const range=Object.entries(labels).map(([role,label])=>{
        const values=[...result.roleHours[role as Role].values()];
        return values.length?`${label}: ${dur(Math.min(...values))} až ${dur(Math.max(...values))}`:`${label}: bez záznamu`;
      }).join(" · ");
      lines.push(`⚖️ *Rozložení hodin podle role:* ${range}.`);
    }
  }
  if(month && obligations){
    lines.push("",`✅ *Povinnosti k ${dates.format(cut)}:* DT ${obligations.dtTotal?obligations.dtDone+"/"+obligations.dtTotal:"bez členů v přehledu"}, kondiční jízdy ${obligations.driverTotal?obligations.driverDone+"/"+obligations.driverTotal:"bez strojníků v přehledu"}.`,
      "Počítáno z dochovaných záznamů a dnešního seznamu oprávněných členů, ne z historického snímku jednotky.");
    if(obligations.nextDt)lines.push(`📌 Nejbližší evidovaná lhůta DT k uvedenému dni: ${dates.format(parseActivityDate(obligations.nextDt))}.`);
  } else if(!month && result.observed){
    const priority=result.requiredRoleGap>0?"Před potvrzením rozpisů přednostně dořešit výpadky velitele nebo strojníka.":result.belowDt>0?"Zaměřit se na náhradníky s DT pro intervaly pod cílem.":"Průběžně kontrolovat rozložení hodin a evidenci záskoků.";
    lines.push(`📌 *Priorita na další období:* ${priority}`);
  }
  if(result.observed>0)lines.push("", "Hodiny jsou z potvrzených rozpisů a evidovaných záskoků, jen uvnitř zvoleného období. Nejde o docházku. U záskoků se DT odvozuje z aktuální evidence členů.");
  return {text:lines.join("\n"),status:now<to?"partial" as const:"closed" as const};
}
