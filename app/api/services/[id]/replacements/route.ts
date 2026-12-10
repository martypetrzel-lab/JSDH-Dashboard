import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminApi } from '@/lib/auth';
import { prepareEmergencyReplacement } from '@/lib/emergency-replacement-server';
import { getPrisma } from '@/lib/prisma';
import { serializeWeeklyService } from '@/lib/weekly-service-data';

export const runtime='nodejs';
const schema=z.object({assignmentId:z.string().min(1),from:z.iso.datetime(),to:z.iso.datetime(),reason:z.string().trim().max(500).optional().default(''),replacementMemberId:z.string().min(1).nullable().optional(),forceManualOverride:z.boolean().optional().default(false),previewToken:z.string().regex(/^[a-f0-9]{64}$/).optional(),recordOnly:z.boolean().optional().default(false)});
const include={assignments:{orderBy:[{role:'asc' as const},{slot:'asc' as const}]},replacements:{include:{originalMember:true,replacementMember:true},orderBy:{from:'asc' as const}},temporaryAssignments:{include:{member:true},orderBy:[{from:'asc' as const},{role:'asc' as const},{slot:'asc' as const}]}};
const auditWarnings=(warnings:string[])=>[...new Set(warnings.map(warning=>warning.toLocaleLowerCase('cs').includes('zdravot')?'zdravotní pravidlo':warning))].join(', ');

export async function POST(request:Request,context:{params:Promise<{id:string}>}){
  if(!(await requireAdminApi()))return NextResponse.json({error:'Nepřihlášený přístup.'},{status:401});
  try{
    const {id}=await context.params,input=schema.parse(await request.json()),from=new Date(input.from),to=new Date(input.to);
    const prisma=getPrisma();
    const strict = Boolean(input.previewToken);
    if ((strict && (!input.replacementMemberId || input.forceManualOverride || input.recordOnly)) || (input.recordOnly && (input.replacementMemberId || input.forceManualOverride)))
      return NextResponse.json({error:"Vyberte způsobilého náhradníka z náhledu."},{status:422});
    const result = await prisma.$transaction(async tx=>{
      const {service,assignment,selected:chosen,issue,selectedWarnings,candidates}=await prepareEmergencyReplacement(id,input.assignmentId,from,to,undefined,input.replacementMemberId,input.forceManualOverride,strict || input.recordOnly,tx);
      const selected=input.recordOnly?null:chosen;
      if (strict && candidates.find(item=>item.id===selected?.id)?.preview?.token!==input.previewToken)
        throw new Error("Rozpis se od náhledu změnil. Zkontrolujte výměnu znovu.");
      const manualOverride=Boolean(input.replacementMemberId&&input.forceManualOverride&&selectedWarnings.length);
      await tx.serviceReplacement.create({data:{serviceId:id,assignmentId:assignment.id,originalMemberId:assignment.memberId,replacementMemberId:selected?.id??null,role:assignment.role,from,to,valid:!!selected,issue:input.recordOnly?"Výpadek zaznamenán bez záskoku.":manualOverride?null:issue,reason:input.reason||null,source:'MANUAL',manualOverride}});
      const warningText=manualOverride&&selectedWarnings.length?` Varování: ${auditWarnings(selectedWarnings)}.`:'';
      await tx.auditLog.create({data:{action:manualOverride?'TEMP_REPLACEMENT_MANUAL_OVERRIDE':'TEMP_REPLACEMENT_CREATED',entity:'WeeklyService',entityId:id,description:`Role ${assignment.role}; původní člen: ${assignment.nameSnapshot}; nový člen: ${selected?.name??'nenalezen'}; od: ${from.toISOString()}; do: ${to.toISOString()}; důvod: ${input.reason||'neuveden'}; stav služby: ${service.status}.${warningText}`,actor:'Administrátor'}});
      return {resolved:!!selected};
    },strict?{isolationLevel:"Serializable"}:undefined);
    const updated=await prisma.weeklyService.findUniqueOrThrow({where:{id},include});
    return NextResponse.json({service:serializeWeeklyService(updated),resolved:result.resolved},{status:201});
  }catch(error){return NextResponse.json({error:error instanceof Error?error.message:'Záskok se nepodařilo vytvořit.'},{status:400});}
}
