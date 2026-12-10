import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminApi } from "@/lib/auth";
import { getPrisma } from "@/lib/prisma";
import {
  DEFAULT_FAIRNESS_SETTINGS,
  DEFAULT_SERVICE_SETTINGS,
  formatServiceDateTime,
  serviceWeeksForMonth,
  shouldCreateMonthDraft,
  rotationBlockedMessage,
  type Role,
} from "@/lib/service";
import { toPlanningCandidates } from "@/lib/service-candidates";
import { serializeWeeklyService } from "@/lib/weekly-service-data";
import { dutyWindow, draftDutyWeek, planRotatingDutyWeek, rotationHorizon, DUTY_EXPLANATION_ACTION, type DutyWeek } from "@/lib/duty-fairness";
import { assertDifferentNeighbourCrew, readDutyWeeks } from "@/lib/duty-fairness-server";

export const runtime = "nodejs";
const schema = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) });

export async function POST(request: Request) {
  if (!(await requireAdminApi()))
    return NextResponse.json(
      { error: "Nepřihlášený přístup." },
      { status: 401 },
    );
  try {
    const { month } = schema.parse(await request.json()),
      prisma = getPrisma();
    const [settings, members] = await Promise.all([
      prisma.settings.findUnique({ where: { id: "default" } }),
      prisma.member.findMany({
        include: {
          unavailability: true,
          recurringUnavailability: { where: { active: true } },
        },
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
    const intervals = serviceWeeksForMonth(month, rules),
      existing = await prisma.weeklyService.findMany({
        where: { weekStart: { in: intervals.map((item) => item.start) } },
        include: { assignments: true },
      }),
      now = new Date(),
      history: DutyWeek[] = intervals.length
        ? await readDutyWeeks(dutyWindow(intervals[0].start, rules), rotationHorizon(intervals.at(-1)!.start,rules))
        : [],
      createdIds: string[] = [],
      errors: { from: string; error: string }[] = [];
    for (const interval of intervals) {
      const saved = existing.find(
        (item) => item.weekStart.getTime() === interval.start.getTime(),
      );
      if (!shouldCreateMonthDraft(saved?.status ?? null)) continue;
      const base = toPlanningCandidates(members,[],interval.start).map(candidate=>({...candidate,
        recurringUnavailable:members.find(member=>member.id===candidate.id)?.recurringUnavailability??[],
      }));
      const solved=planRotatingDutyWeek(base,history,interval,now,rules,fairness);
      if (!solved.plan) {
        const diagnostic = solved.diagnostic,
          role =
            diagnostic?.missingRole === "COMMANDER"
              ? "Velitel"
              : diagnostic?.missingRole === "DRIVER"
                ? "Strojník"
                : "Hasič";
        errors.push({
          from: interval.start.toISOString(),
          error: solved.rotationBlocked ? rotationBlockedMessage : diagnostic
            ? `Týden nelze kompletně pokrýt. Kritický interval: ${formatServiceDateTime(diagnostic.from, rules.timezone)} → ${formatServiceDateTime(diagnostic.to, rules.timezone)}. Chybí: ${role}. Vhodných dostupných kandidátů: ${diagnostic.availableCandidates}.`
            : "Týden nelze kompletně pokrýt.",
        });
        continue;
      }
      const plan = solved.plan;
      const explanation=solved.explanation!;
      const id = await prisma.$transaction(async (tx) => {
        await assertDifferentNeighbourCrew(tx,interval.start,rules,plan.crew.map(item=>item.member.id));
        const service = await tx.weeklyService.create({
            data: {
              weekStart: interval.start,
              weekEnd: interval.end,
              status: "DRAFT",
              needsCrewChange: Boolean(solved.dtWarning),
              crewIssue: solved.dtWarning,
            },
          }),
          slots = new Map<Role, number>(),
          assignmentIds = new Map<string, string>();
        for (const assignment of plan.crew) {
          const slot = (slots.get(assignment.role) ?? 0) + 1;
          slots.set(assignment.role, slot);
          const record = await tx.weeklyServiceAssignment.create({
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
          assignmentIds.set(assignment.assignmentId, record.id);
        }
        if (plan.replacements.length)
          await tx.serviceReplacement.createMany({
            data: plan.replacements.map((item) => ({
              ...item,
              assignmentId: assignmentIds.get(item.assignmentId)!,
              serviceId: service.id,
              source: "RECURRING",
            })),
          });
        await tx.auditLog.create({
          data: {
            action: "WEEK_DRAFT_CREATED",
            entity: "WeeklyService",
            entityId: service.id,
            description: `Návrh služby byl vytvořen v měsíčním plánu ${month}.${solved.dtWarning ? " " + solved.dtWarning : ""}`,
            actor: "Administrátor",
          },
        });
        await tx.auditLog.create({ data: {
          action: DUTY_EXPLANATION_ACTION, entity: "WeeklyService", entityId: service.id,
          description: JSON.stringify(explanation), actor: "Systém",
        } });
        return service.id;
      },{isolationLevel:"Serializable"});
      createdIds.push(id);
      history.push(draftDutyWeek(interval,plan));
    }
    await prisma.auditLog.create({
      data: {
        action: "MONTH_PLAN_CREATED",
        entity: "MonthlyPlan",
        entityId: month,
        description: `Měsíční plán ${month} byl vytvořen; nové návrhy: ${createdIds.length}.`,
        actor: "Administrátor",
      },
    });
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
      services: services.map(serializeWeeklyService),
      created: createdIds.length,
      errors,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Měsíční plán se nepodařilo vytvořit.",
      },
      { status: 400 },
    );
  }
}
