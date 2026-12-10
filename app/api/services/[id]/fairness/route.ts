import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/auth";
import { DUTY_EXPLANATION_ACTION, matchesDutyCrew, type DutyExplanation } from "@/lib/duty-fairness";
import { getPrisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function GET(_request: Request, context: { params: Promise<{id:string}> }) {
  if (!(await requireAdminApi())) return NextResponse.json({error:"Nepřihlášený přístup."},{status:401});
  const { id } = await context.params;
  const prisma = getPrisma();
  const [service, log] = await Promise.all([
    prisma.weeklyService.findUnique({where:{id},select:{status:true,assignments:{select:{memberId:true,role:true}}}}),
    prisma.auditLog.findFirst({where:{entity:"WeeklyService",entityId:id,action:DUTY_EXPLANATION_ACTION},orderBy:[{timestamp:"desc"},{id:"desc"}],select:{description:true}}),
  ]);
  if (!service) return NextResponse.json({error:"Služba nebyla nalezena."},{status:404});
  let explanation: DutyExplanation | null = null;
  if (service.status !== "CANCELLED" && log) {
    try {
      const snapshot: DutyExplanation = JSON.parse(log.description);
      if (snapshot.version === 1 && Array.isArray(snapshot.rows) && matchesDutyCrew(snapshot, service.assignments)) explanation = snapshot;
    } catch { /* Older or unreadable logs must not invent an explanation. */ }
  }
  return NextResponse.json({explanation},{headers:{"Cache-Control":"private, no-store"}});
}
