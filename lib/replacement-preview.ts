import { createHash } from "node:crypto";
import { eligibility, getReplacementAvailability, intervalsOverlap, type Candidate, type Role } from "./service.ts";

type Position = { id:string; memberId:string; role:Role };
type Substitution = { assignmentId:string; replacementMemberId:string|null; from:Date; to:Date; valid:boolean; source:string };

export function previewReplacement(
  positions: Position[], replacements: Substitution[], roster: Candidate[],
  assignmentId: string, substituteId: string, from:Date, to:Date, minimumDt:number, targetDt=Math.max(2,minimumDt),
) {
  const members=new Map(roster.map(member=>[member.id,member]));
  const relevant=replacements.filter(item=>item.assignmentId!==assignmentId && intervalsOverlap(item.from,item.to,from,to));
  const points=[...new Set([+from,+to,...relevant.flatMap(item=>[Math.max(+from,+item.from),Math.min(+to,+item.to)])])].sort((a,b)=>a-b);
  const problems=new Set<string>();
  const layoutOkay=positions.length===4 && positions.filter(x=>x.role==="COMMANDER").length===1
    && positions.filter(x=>x.role==="DRIVER").length===1 && positions.filter(x=>x.role==="FIREFIGHTER").length===2
    && positions.some(x=>x.id===assignmentId);
  let minDt=positions.length;
  const segments=points.slice(0,-1).map((point,i)=>{
    const start=new Date(point), stop=new Date(points[i+1]);
    const used=new Set<string>(), missing=new Set<Role>();
    let dt=0;
    const active=positions.map(item=>{
      const covering=relevant.filter(row=>row.assignmentId===item.id && +row.from<=point && +row.to>=+stop)
        .sort((a,b)=>Number(b.source==="MANUAL")-Number(a.source==="MANUAL")||+b.from-+a.from)[0];
      const id=item.id===assignmentId ? substituteId : covering ? (covering.valid ? covering.replacementMemberId : null) : item.memberId;
      const member=id ? members.get(id) : undefined;
      const covered=member && !used.has(member.id) && eligibility(member,item.role,start,stop).eligible
        && getReplacementAvailability(member,start,stop).available;
      if (!covered) { missing.add(item.role); return [item.id,item.role,null]; }
      used.add(member.id);
      if (member.dt) dt++;
      return [item.id,item.role,member.id];
    });
    if (missing.has("COMMANDER")) problems.add("V části intervalu chybí způsobilý velitel.");
    if (missing.has("DRIVER")) problems.add("V části intervalu chybí způsobilý strojník.");
    if (missing.has("FIREFIGHTER")) problems.add("V části intervalu nejsou pokryté obě pozice hasičů.");
    minDt=Math.min(minDt,dt);
    return {start:point, stop:+stop, active, dt};
  });
  const rolesCovered=layoutOkay && !problems.size && segments.length>0;
  if (!layoutOkay || !segments.length) problems.add("Není k dispozici úplná sestava 3+1 nebo platný interval.");
  if (minDt<minimumDt) problems.add(`Po výměně není pokryté nastavené minimum ${minimumDt} DT v celém intervalu.`);
  const eligible=rolesCovered && minDt>=minimumDt;
  const token=createHash("sha256").update(JSON.stringify([assignmentId,substituteId,minimumDt,targetDt,segments])).digest("hex");
  return {eligible, rolesCovered, minDt, minimumDt, targetDt, warning:eligible && minDt<targetDt ? `Pokrytí DT po změně: ${minDt}/${targetDt}. Návrh je pod cílem DT; před potvrzením zkontrolujte sestavu.` : null, problems:[...problems],token};
}
