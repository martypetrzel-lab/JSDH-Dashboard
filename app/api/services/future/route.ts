import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminApi } from "@/lib/auth";
import { getPrisma } from "@/lib/prisma";
import {
  DEFAULT_FAIRNESS_SETTINGS,
  DEFAULT_SERVICE_SETTINGS,
  formatServiceDateTime,
  rotationBlockedMessage,
  serviceDeletionAuditDescription,
  serviceMonthKey,
  serviceWeek,
  serviceWeeksForMonth,
  type Candidate,
  type CoveredWeekPlan,
  type Role,
} from "@/lib/service";
import { serializeWeeklyService } from "@/lib/weekly-service-data";
import { toPlanningCandidates } from "@/lib/service-candidates";
import { dutyWindow, draftDutyWeek, planRotatingDutyWeek, rotationHorizon, DUTY_EXPLANATION_ACTION, type DutyExplanation, type DutyWeek } from "@/lib/duty-fairness";
import { assertDifferentNeighbourCrew, readDutyWeeks } from "@/lib/duty-fairness-server";

export const runtime = "nodejs";
const schema = z.object({
  action: z.enum(["DELETE_FROM", "REGENERATE_FROM", "REGENERATE_MONTH"]),
  from: z.iso.datetime(),
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional(),
  confirmedAcknowledged: z.boolean().optional().default(false),
});

export async function POST(request: Request) {
  if (!(await requireAdminApi()))
    return NextResponse.json(
      { error: "Nepřihlášený přístup." },
      { status: 401 },
    );
  try {
    const input = schema.parse(await request.json()),
      from = new Date(input.from),
      prisma = getPrisma();
    const [settings, members, allServices] = await Promise.all([
      prisma.settings.findUnique({ where: { id: "default" } }),
      prisma.member.findMany({
        include: {
          unavailability: true,
          recurringUnavailability: { where: { active: true } },
        },
      }),
      prisma.weeklyService.findMany({
        where: {
          weekStart: { gte: from },
          status: { in: ["DRAFT", "CONFIRMED"] },
        },
        include: {
          assignments: { orderBy: [{ role: "asc" }, { slot: "asc" }] },
          replacements: { select: { id: true } },
        },
        orderBy: { weekStart: "asc" },
      }),
    ]);
    const rules = settings
      ? {
          weekStartDay: settings.weekStartDay,
          weekStartHour: settings.weekStartHour,
          weekEndDay: settings.weekEndDay,
          weekEndHour: settings.weekEndHour,
          minimumDt: settings.minimumDt,
          timezone: settings.timezone,
        }
      : DEFAULT_SERVICE_SETTINGS;
    const fairness = settings
      ? {
          fairDraw: settings.fairDraw,
          considerTotal: settings.considerTotal,
          considerRole: settings.considerRole,
          preferRested: settings.preferRested,
          allowConsecutive: settings.allowConsecutive,
        }
      : DEFAULT_FAIRNESS_SETTINGS;
    if (from < serviceWeek(new Date(), rules).start)
      return NextResponse.json(
        { error: "Minulé služby nelze hromadně odstranit ani přegenerovat." },
        { status: 409 },
      );
    const month = input.month ?? serviceMonthKey(from, rules.timezone),
      monthStarts = new Set(
        serviceWeeksForMonth(month, rules).map((item) => item.start.getTime()),
      );
    const targets =
      input.action === "REGENERATE_MONTH"
        ? allServices.filter((item) =>
            monthStarts.has(item.weekStart.getTime()),
          )
        : allServices;
    if (
      targets.some((item) => item.status === "CONFIRMED") &&
      !input.confirmedAcknowledged
    )
      return NextResponse.json(
        {
          error: "Součástí výběru jsou již potvrzené služby.",
          requiresConfirmedAcknowledgement: true,
        },
        { status: 409 },
      );
    const auditRows = targets.map((service) => ({
      action: "SERVICE_DELETED",
      entity: "WeeklyService",
      entityId: service.id,
      description: serviceDeletionAuditDescription({
        from: service.weekStart,
        to: service.weekEnd,
        status: service.status,
        crew: service.assignments.map((item) => ({
          role: item.role,
          name: item.nameSnapshot,
        })),
        replacementCount: service.replacements.length,
      }),
      actor: "Administrátor",
    }));
    if (input.action === "DELETE_FROM") {
      await prisma.$transaction(async (tx) => {
        if (auditRows.length) await tx.auditLog.createMany({ data: auditRows });
        await tx.weeklyService.deleteMany({
          where: { id: { in: targets.map((item) => item.id) } },
        });
      });
      return NextResponse.json({ deleted: targets.length, services: [] });
    }
    const intervals =
      input.action === "REGENERATE_MONTH"
        ? serviceWeeksForMonth(month, rules).filter(
            (item) => item.start >= from,
          )
        : targets.map((item) => ({ start: item.weekStart, end: item.weekEnd }));
    if (!intervals.length)
      return NextResponse.json(
        { error: "Od zvoleného týdne nejsou žádné služby k přegenerování." },
        { status: 404 },
      );
    const now=new Date();
    const replacing=new Set(targets.map(item=>+item.weekStart));
    const history:DutyWeek[]=(await readDutyWeeks(dutyWindow(intervals[0].start,rules),rotationHorizon(intervals.at(-1)!.start,rules)))
      .filter(item=>!replacing.has(+item.weekStart));
    const recurring=new Map(members.map(member=>[member.id,member.recurringUnavailability]));
    const people:Candidate[]=toPlanningCandidates(members,[],intervals[0].start).map(person=>({...person,recurringUnavailable:recurring.get(person.id)??[]}));
    const planned:(CoveredWeekPlan & {start:Date;end:Date;explanation:DutyExplanation;dtWarning:string|null})[]=[];
    for(const interval of intervals){
      const solved=planRotatingDutyWeek(people,history,interval,now,rules,fairness);
      if(!solved.plan){
        const d=solved.diagnostic,role=d?.missingRole==="COMMANDER"?"velitel":d?.missingRole==="DRIVER"?"strojník":"hasič";
        const detail=d?` Kritický interval: ${formatServiceDateTime(d.from,rules.timezone)} → ${formatServiceDateTime(d.to,rules.timezone)}; chybí ${role}.`:"";
        return NextResponse.json({error:`${formatServiceDateTime(interval.start,rules.timezone)}: ${solved.rotationBlocked?rotationBlockedMessage:"Týden nelze kompletně pokrýt."+detail} Původní služby zůstaly beze změny.`},{status:422});
      }
      planned.push({...interval,...solved.plan,explanation:solved.explanation!,dtWarning:solved.dtWarning});
      history.push(draftDutyWeek(interval,solved.plan));
    }
    await prisma.$transaction(async (tx) => {
      if (auditRows.length) await tx.auditLog.createMany({ data: auditRows });
      await tx.weeklyService.deleteMany({
        where: { id: { in: targets.map((item) => item.id) } },
      });
      for (const item of planned) {
        await assertDifferentNeighbourCrew(tx,item.start,rules,item.crew.map(slot=>slot.member.id));
        const service = await tx.weeklyService.create({
            data: { weekStart: item.start, weekEnd: item.end, status: "DRAFT", needsCrewChange: Boolean(item.dtWarning), crewIssue: item.dtWarning },
          }),
          slots = new Map<Role, number>(),
          assignmentIds = new Map<string, string>();
        for (const assignment of item.crew) {
          const slot = (slots.get(assignment.role) ?? 0) + 1;
          slots.set(assignment.role, slot);
          const saved = await tx.weeklyServiceAssignment.create({
            data: {
              serviceId: service.id,
              memberId: assignment.member.id,
              role: assignment.role,
              slot,
              selectionMode: "AUTO",
              nameSnapshot: assignment.member.name,
              roleSnapshot: assignment.role,
              dtSnapshot: assignment.member.dt,
            },
          });
          assignmentIds.set(assignment.assignmentId, saved.id);
        }
        if (item.replacements.length)
          await tx.serviceReplacement.createMany({
            data: item.replacements.map((replacement) => ({
              ...replacement,
              assignmentId: assignmentIds.get(replacement.assignmentId)!,
              serviceId: service.id,
              source: "RECURRING",
            })),
          });
        await tx.auditLog.create({data:{action:DUTY_EXPLANATION_ACTION,entity:"WeeklyService",entityId:service.id,description:JSON.stringify(item.explanation),actor:"Systém"}});
      }
      await tx.auditLog.create({
        data: {
          action: "SERVICE_RANGE_REGENERATED",
          entity: "WeeklyService",
          entityId: input.from,
          description: `Služby od ${input.from} byly znovu vypočteny z aktuálních dat; počet týdnů: ${planned.length}.`,
          actor: "Administrátor",
        },
      });
    },{isolationLevel:"Serializable",timeout:30000});
    const services = await prisma.weeklyService.findMany({
      where: { weekStart: { in: intervals.map((item) => item.start) } },
      include: {
        assignments: { orderBy: [{ role: "asc" }, { slot: "asc" }] },
        replacements: {
          include: { originalMember: true, replacementMember: true },
          orderBy: { from: "asc" },
        },
        temporaryAssignments: { include: { member: true }, orderBy: [{ from: "asc" }, { role: "asc" }, { slot: "asc" }] },
      },
      orderBy: { weekStart: "asc" },
    });
    return NextResponse.json({
      deleted: targets.length,
      regenerated: services.length,
      services: services.map(serializeWeeklyService),
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Budoucí služby se nepodařilo změnit.",
      },
      { status: 400 },
    );
  }
}
