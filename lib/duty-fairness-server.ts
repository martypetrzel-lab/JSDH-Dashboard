import type { Prisma } from "@/generated/prisma/client";
import { getPrisma } from "./prisma";
import { nextServiceWeek, previousServiceStart, repeatsAdjacentCrew, rotationBlockedMessage, type ServiceTimeSettings } from "./service";

export async function readDutyWeeks(from: Date, until: Date, db?: Prisma.TransactionClient) {
  return (db??getPrisma()).weeklyService.findMany({
    where: { status: { in: ["CONFIRMED", "DRAFT"] }, weekStart: { lt: until }, weekEnd: { gt: from } },
    orderBy: { weekStart: "asc" },
    select: {
      status: true, weekStart: true, weekEnd: true, confirmedAt: true,
      assignments: { select: { id: true, memberId: true, role: true } },
      replacements: { select: { assignmentId: true, replacementMemberId: true, from: true, to: true, valid: true, source: true } },
    },
  });
}

/** Recheck inside the same serializable transaction that stores the new crew. */
export async function assertDifferentNeighbourCrew(db:Prisma.TransactionClient, start:Date, rules:ServiceTimeSettings, ids:string[]) {
  const neighbours=await db.weeklyService.findMany({
    where:{status:{in:["DRAFT","CONFIRMED"]},weekStart:{in:[previousServiceStart(start,rules),nextServiceWeek(start,rules).start]}},
    select:{assignments:{select:{memberId:true}}},
  });
  if(neighbours.some(row=>repeatsAdjacentCrew(ids,{previous:row.assignments.map(x=>x.memberId)})))throw new Error(rotationBlockedMessage);
}
