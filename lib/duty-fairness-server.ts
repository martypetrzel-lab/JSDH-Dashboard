import { getPrisma } from "./prisma";

export async function readDutyWeeks(from: Date, until: Date) {
  return getPrisma().weeklyService.findMany({
    where: { status: { in: ["CONFIRMED", "DRAFT"] }, weekStart: { lt: until }, weekEnd: { gt: from } },
    orderBy: { weekStart: "asc" },
    select: {
      status: true, weekStart: true, weekEnd: true, confirmedAt: true,
      assignments: { select: { id: true, memberId: true, role: true } },
      replacements: { select: { assignmentId: true, replacementMemberId: true, from: true, to: true, valid: true, source: true } },
    },
  });
}
