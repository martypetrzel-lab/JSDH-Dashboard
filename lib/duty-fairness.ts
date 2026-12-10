import { adjacentDutyRoleRepeats, baseCrewEligibility, nextServiceWeek, previousServiceStart, secondWeekDutyRoleRepeats, solveWeeklyDraft, type CrewRotation, type Assignment, type Candidate, type FairnessSettings, type Role, type ServiceTimeSettings } from "./service.ts";

export const DUTY_WEEKS = 12;
export const DUTY_EXPLANATION_ACTION = "WEEK_DRAW_FAIRNESS_V1";
const HOUR = 3600000;
const ROLES = ["COMMANDER", "DRIVER", "FIREFIGHTER"] as const;

export type DutyWeek = {
  status: string;
  weekStart: Date;
  weekEnd: Date;
  confirmedAt?: Date | null;
  assignments: { id: string; memberId: string; role: Role }[];
  replacements: { assignmentId: string; replacementMemberId: string | null; from: Date; to: Date; valid: boolean; source: string }[];
};

export type DutyTime = {
  total: number;
  byRole: Record<Role, number>;
  projectedTotal: number;
  projectedByRole: Record<Role, number>;
  lastService: Date | null;
  servedPreviousWeek: boolean;
};

function zeroRoles(): Record<Role, number> { return { COMMANDER: 0, DRIVER: 0, FIREFIGHTER: 0 }; }

/** Counts effective positions in the recorded roster, not physical attendance. */
export function dutyTimeByMember(weeks: DutyWeek[], from: Date, until: Date, now: Date, previousStart: Date) {
  const members = new Map<string, DutyTime>();
  const historicalEnd = Math.min(+now, +until);
  for (const week of weeks) {
    if (week.status !== "CONFIRMED" && week.status !== "DRAFT") continue;
    const start = Math.max(+from, +week.weekStart);
    const end = Math.min(+until, +week.weekEnd);
    if (start >= end) continue;
    const points = [...new Set([start, end, historicalEnd, ...week.replacements.flatMap((item) => [+item.from, +item.to])])]
      .filter((point) => point >= start && point <= end).sort((a,b) => a-b);
    const assignments = [...week.assignments].sort((a,b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role));
    for (let i=0; i+1<points.length; i++) {
      const t = points[i], stop = points[i+1];
      if (t < historicalEnd && (week.status !== "CONFIRMED" || (week.confirmedAt && +week.confirmedAt > +now))) continue;
      const used = new Set<string>();
      for (const assignment of assignments) {
        const active = week.replacements.filter((item) => item.assignmentId === assignment.id && +item.from <= t && t < +item.to);
        // Manual overrides take precedence. An unresolved interval credits nobody.
        const replacement = active.sort((a,b) => Number(b.source === "MANUAL") - Number(a.source === "MANUAL") || +b.from - +a.from || +a.to - +b.to)[0];
        const id = replacement ? (replacement.valid ? replacement.replacementMemberId : null) : assignment.memberId;
        if (!id || used.has(id)) continue;
        used.add(id);
        const row = members.get(id) ?? { total: 0, byRole: zeroRoles(), projectedTotal: 0, projectedByRole: zeroRoles(), lastService: null, servedPreviousWeek: false };
        if (t < historicalEnd) {
          row.total += stop-t;
          row.byRole[assignment.role] += stop-t;
          if (!row.lastService || +row.lastService < stop) row.lastService = new Date(stop);
        } else {
          row.projectedTotal += stop-t;
          row.projectedByRole[assignment.role] += stop-t;
        }
        if (+week.weekStart === +previousStart) row.servedPreviousWeek = true;
        members.set(id,row);
      }
    }
  }
  return members;
}

export function dutyWindow(start: Date, settings: ServiceTimeSettings) {
  return previousServiceStart(start, settings, DUTY_WEEKS);
}

export function useDutyTime(candidates: Candidate[], weeks: DutyWeek[], start: Date, now: Date, settings: ServiceTimeSettings, basis: "effective" | "primary" = "effective"): Candidate[] {
  // For drawing the main crew, a substitute is neither a primary assignment
  // nor a reason to take credit away from the listed primary member.
  const countedWeeks = basis === "primary" ? weeks.map(week => ({ ...week, replacements: [] })) : weeks;
  const data = dutyTimeByMember(countedWeeks, dutyWindow(start, settings), start, now, previousServiceStart(start, settings));
  return candidates.map((candidate) => {
    const row = data.get(candidate.id);
    return { ...candidate, serviceCount: row?.total ?? 0, roleServiceCount: row?.byRole ?? zeroRoles(),
      plannedServiceTime: row?.projectedTotal ?? 0, plannedRoleTime: row?.projectedByRole ?? zeroRoles(),
      lastService: row?.lastService ?? null, servedPreviousWeek: row?.servedPreviousWeek ?? false };
  });
}
const toHours = (ms: number) => ms/HOUR;
export function explainDutyDraw(crew: Assignment[], candidates: Candidate[], start: Date, end: Date, now: Date, settings: ServiceTimeSettings, fairness: FairnessSettings, coveredDt: number, repeatedMembers: number | null = null, rotation?:CrewRotation, basis?: "primary") {
  return {
    version: 1 as const,
    basis,
    windowFrom: dutyWindow(start,settings).toISOString(),
    recordedThrough: new Date(Math.min(+now,+start)).toISOString(),
    targetDt: Math.max(2, settings.minimumDt),
    coveredDt,
    repeatedMembers,
    keyRoleRepeats:crew.filter(item=>item.role!=="FIREFIGHTER").map(item=>({
      role:item.role,
      neighbours:rotation?adjacentDutyRoleRepeats(item.role,item.member.id,rotation):0,
    })).filter(item=>item.neighbours>0),
    secondWeekRoleRepeats:crew.filter(item=>item.role!=="FIREFIGHTER").map(item=>({
      role:item.role,
      weeks:rotation?secondWeekDutyRoleRepeats(item.role,item.member.id,rotation):0,
    })).filter(item=>item.weeks>0),
    considerRole: fairness.considerRole,
    considerTotal: fairness.considerTotal,
    rows: crew.map(({member,role}) => {
      const able = candidates.filter(c=>baseCrewEligibility(c,role,start,end).eligible);
      return {
        memberId: member.id, role,
        roleHours: toHours(member.roleServiceCount?.[role] ?? 0),
        totalHours: toHours(member.serviceCount),
        plannedHours: toHours(member.plannedServiceTime ?? 0),
        eligibleCount: able.length,
        lowerRoleHoursCount: able.filter(c=>(c.roleServiceCount?.[role] ?? 0)<(member.roleServiceCount?.[role] ?? 0)).length,
      };
    }),
  };
}
export type DutyExplanation = ReturnType<typeof explainDutyDraw>;

export function matchesDutyCrew(explanation: DutyExplanation, current: {memberId:string;role:string}[]) {
  return explanation.rows.length === current.length && explanation.rows.every(row=>current.some(item=>item.memberId===row.memberId && item.role===row.role));
}

export function rotationHorizon(start: Date, settings: ServiceTimeSettings) {
  return new Date(+nextServiceWeek(nextServiceWeek(start,settings).start,settings).start+1);
}

export function dutyAdjacentCrews(weeks:DutyWeek[], start:Date, settings:ServiceTimeSettings):CrewRotation {
  const at=(date:Date)=>weeks.find(item=>(item.status==="DRAFT" || item.status==="CONFIRMED") && +item.weekStart===+date)?.assignments;
  const previous=at(previousServiceStart(start,settings)),next=at(nextServiceWeek(start,settings).start);
  const roles=(items:typeof previous)=>items ? {
    COMMANDER:items.find(item=>item.role==="COMMANDER")?.memberId,
    DRIVER:items.find(item=>item.role==="DRIVER")?.memberId,
  } : undefined;
  return {previous:previous?.map(item=>item.memberId),next:next?.map(item=>item.memberId),
    previousRoles:roles(previous),nextRoles:roles(next),
    earlierRoles:roles(at(previousServiceStart(start,settings,2))),
    laterRoles:roles(at(nextServiceWeek(nextServiceWeek(start,settings).start,settings).start))};
}

export function planRotatingDutyWeek(base:Candidate[], weeks:DutyWeek[], interval:{start:Date;end:Date}, now:Date, rules:ServiceTimeSettings, fairness:FairnessSettings, random=Math.random) {
  const candidates=useDutyTime(base,weeks,interval.start,now,rules,"primary");
  const rotation=dutyAdjacentCrews(weeks,interval.start,rules);
  const solved=solveWeeklyDraft(candidates,interval.start,interval.end,rules.minimumDt,fairness,random,rotation);
  return {...solved, explanation:solved.plan ? explainDutyDraw(solved.plan.crew,candidates,interval.start,interval.end,now,rules,fairness,solved.coverageDt??0,solved.repeatedMembers,rotation,"primary"):null};
}

export function draftDutyWeek(interval:{start:Date;end:Date}, plan:NonNullable<ReturnType<typeof solveWeeklyDraft>["plan"]>):DutyWeek {
  return {status:"DRAFT",weekStart:interval.start,weekEnd:interval.end,
    assignments:plan.crew.map(item=>({id:item.assignmentId,memberId:item.member.id,role:item.role})),
    replacements:plan.replacements.map(item=>({...item,source:"RECURRING"}))};
}
