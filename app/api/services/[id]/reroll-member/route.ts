import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminApi } from "@/lib/auth";
import { getPrisma } from "@/lib/prisma";
import { adjacentDutyRoleRepeats, DEFAULT_SERVICE_SETTINGS, getReplacementAvailability, replacementCandidates, repeatsAdjacentCrew, type Assignment } from "@/lib/service";
import { toPlanningCandidates } from "@/lib/service-candidates";
import { serializeWeeklyService } from "@/lib/weekly-service-data";
import { refreshHardUnavailabilityForMembers } from "@/lib/service-availability-server";
import { syncServiceReplacements } from "@/lib/service-replacements-server";
import { dutyAdjacentCrews, dutyWindow, rotationHorizon, useDutyTime } from "@/lib/duty-fairness";
import { assertDifferentNeighbourCrew, readDutyWeeks } from "@/lib/duty-fairness-server";

export const runtime="nodejs";
const schema=z.object({role:z.enum(["COMMANDER","DRIVER","FIREFIGHTER"]),slot:z.number().int().min(1).max(2)});

export async function POST(request:Request,context:{params:Promise<{id:string}>}){
  if(!(await requireAdminApi()))return NextResponse.json({error:"Nepřihlášený přístup."},{status:401});
  try {
    const {id}=await context.params,input=schema.parse(await request.json()),prisma=getPrisma();
    const [service,settings,members]=await Promise.all([
      prisma.weeklyService.findUnique({where:{id},include:{assignments:{orderBy:[{role:"asc"},{slot:"asc"}]}}}),
      prisma.settings.findUnique({where:{id:"default"}}),
      prisma.member.findMany({include:{unavailability:true,recurringUnavailability:{where:{active:true}}}}),
    ]);
    if(!service)return NextResponse.json({error:"Služba nebyla nalezena."},{status:404});
    if(service.status==="CANCELLED")return NextResponse.json({error:"Zrušenou službu nelze přelosovat."},{status:409});
    const index=service.assignments.findIndex(item=>item.role===input.role&&item.slot===input.slot);
    if(index<0)return NextResponse.json({error:"Pozice nebyla nalezena."},{status:404});
    const rules=settings??DEFAULT_SERVICE_SETTINGS, {weekStart,weekEnd}=service, changed=service.assignments[index];
    const weeks=await readDutyWeeks(dutyWindow(weekStart,rules),rotationHorizon(weekStart,rules));
    const rotation=dutyAdjacentCrews(weeks,weekStart,rules),previous=new Set(rotation.previous);
    const candidates=useDutyTime(toPlanningCandidates(members,[],weekStart).map(m=>({...m,recurringUnavailable:members.find(person=>person.id===m.id)?.recurringUnavailability??[]})),weeks,weekStart,new Date(),rules,"primary");
    const assignments:Assignment[]=service.assignments.map(item=>({role:item.role,member:candidates.find(member=>member.id===item.memberId)!,mode:item.selectionMode}));
    const floor=service.status==="CONFIRMED"?Math.max(2,rules.minimumDt):rules.minimumDt;
    const valid=replacementCandidates(assignments,index,candidates,weekStart,weekEnd,floor)
      .filter(candidate=>getReplacementAvailability(candidate,weekStart,weekEnd).available)
      .filter(candidate=>!repeatsAdjacentCrew(service.assignments.map((item,i)=>i===index?candidate.id:item.memberId),rotation))
      .map(candidate=>({candidate,tie:settings?.fairDraw===false?0:Math.random()}))
      .sort((a,b)=>adjacentDutyRoleRepeats(input.role,a.candidate.id,rotation)-adjacentDutyRoleRepeats(input.role,b.candidate.id,rotation)||Number(previous.has(a.candidate.id))-Number(previous.has(b.candidate.id))||
        (settings?.considerRole===false?0:(a.candidate.roleServiceCount?.[input.role]??0)-(b.candidate.roleServiceCount?.[input.role]??0))||
        (settings?.considerTotal===false?0:a.candidate.serviceCount-b.candidate.serviceCount)||
        (settings?.considerRole===false?0:(a.candidate.plannedRoleTime?.[input.role]??0)-(b.candidate.plannedRoleTime?.[input.role]??0))||
        (settings?.considerTotal===false?0:(a.candidate.plannedServiceTime??0)-(b.candidate.plannedServiceTime??0))||a.tie-b.tie);
    const replacement=valid[0]?.candidate;
    if(!replacement)return NextResponse.json({error:"Pro tuto pozici není dostupná obměna, která zachová pravidla posádky a nezopakuje čtveřici ze sousedního týdne. Zkuste navrhnout celou posádku nebo plán upravte ručně."},{status:422});
    await prisma.$transaction(async tx=>{
      const current=await tx.weeklyService.findUniqueOrThrow({where:{id},include:{assignments:true}});
      if(current.status!==service.status || current.assignments.length!==service.assignments.length ||
        current.assignments.some(item=>!service.assignments.some(original=>original.id===item.id&&original.memberId===item.memberId&&original.role===item.role&&original.slot===item.slot)))
        throw new Error("Sestava se mezitím změnila. Načtěte ji znovu.");
      await assertDifferentNeighbourCrew(tx,weekStart,rules,service.assignments.map((item,i)=>i===index?replacement.id:item.memberId));
      await tx.serviceReplacement.deleteMany({where:{assignmentId:changed.id}});
      await tx.weeklyServiceAssignment.update({where:{id:changed.id},data:{memberId:replacement.id,selectionMode:"AUTO",nameSnapshot:replacement.name,roleSnapshot:input.role,dtSnapshot:replacement.dt}});
      await tx.auditLog.create({data:{action:"MEMBER_REROLLED",entity:"WeeklyService",entityId:id,description:`Pozice ${input.role} byla přelosována z ${changed.nameSnapshot} na ${replacement.name}; stav: ${service.status}.`,actor:"Administrátor"}});
    },{isolationLevel:"Serializable"});
    await syncServiceReplacements(id);
    await refreshHardUnavailabilityForMembers([...service.assignments.map(item=>item.memberId),replacement.id]);
    const updated=await prisma.weeklyService.findUniqueOrThrow({where:{id},include:{assignments:{orderBy:[{role:"asc"},{slot:"asc"}]},replacements:{include:{originalMember:true,replacementMember:true},orderBy:{from:"asc"}}}});
    return NextResponse.json({service:serializeWeeklyService(updated),updatedConfirmed:service.status==="CONFIRMED"});
  }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Člena se nepodařilo přelosovat."},{status:400});}
}
