"use client";
import { useState } from "react";
import type { DutyExplanation } from "@/lib/duty-fairness";
import type { DashboardService } from "@/lib/weekly-service-data";

const hour = new Intl.NumberFormat("cs-CZ", { maximumFractionDigits: 1 });
export function DutyDrawExplanation({ service, timezone }: { service: DashboardService; timezone: string }) {
  const [result, setResult] = useState<DutyExplanation | null>();
  const [failed, setFailed] = useState(false);
  const load = async () => {
    setFailed(false);
    setResult(undefined);
    try {
      const response = await fetch(`/api/services/${encodeURIComponent(service.id)}/fairness`, { cache:"no-store" });
      if (!response.ok) throw new Error();
      const body = await response.json() as {explanation: DutyExplanation | null};
      setResult(body.explanation);
    } catch { setFailed(true); }
  };
  const date = (value:string) => new Date(value).toLocaleDateString("cs-CZ",{timeZone:timezone});
  return <details className="duty-draw-explanation" onToggle={event=>{if(event.currentTarget.open)void load();}}>
    <summary>Proč právě tahle posádka?</summary>
    {failed ? <p>Vysvětlení se nepodařilo načíst. Zavřete ho a zkuste znovu.</p>
    : result === undefined ? <p role="status">Načítám vysvětlení…</p>
    : result === null ? <p>Pro tuto sestavu nemáme uložené vysvětlení. Zobrazí se u nového automatického návrhu.</p>
    : <>
      <p>Záznam z losování: hodiny podle {result.basis === "primary" ? "hlavní sestavy potvrzených rozpisů (bez záskoků)" : "potvrzených rozpisů a záskoků"} od {date(result.windowFrom)} do {date(result.recordedThrough)}. Nejde o evidenci fyzické docházky.</p>
      <p>Nejdřív musí být obsazené povinné role a pokryté výpadky. Pokrytí DT při losování: {result.coveredDt}/{result.targetDt}. {result.considerRole && result.considerTotal ? "Přednost mají menší hodiny v dané roli, potom menší hodiny celkem." : result.considerRole ? "Přednost mají menší hodiny v dané roli." : result.considerTotal ? "Přednost mají menší hodiny celkem." : "Porovnání hodin je v nastavení vypnuté."} Budoucí plánované hodiny se používají jen při shodě v odsloužených hodinách, pokud se hodiny porovnávají.</p>
      {typeof result.repeatedMembers==="number"&&<p>Střídání posádky: z minulého týdne zůstává {result.repeatedMembers} ze 4 členů. Při stejném pokrytí DT se nejdřív střídá velitel a strojník, pak ostatní členové. Celá stejná čtveřice se nelosuje.</p>}
      {!!result.keyRoleRepeats?.length&&<p>{result.keyRoleRepeats.map(item=>item.role==="COMMANDER"?"Velitel":"Strojník").join(" a ")} zůstává i v sousedním týdnu: při stejném pokrytí služby a DT se nepodařilo sestavit kombinaci s menším opakováním klíčových funkcí.</p>}
      {!!result.secondWeekRoleRepeats?.length&&<p>{result.secondWeekRoleRepeats.map(item=>item.role==="COMMANDER"?"Velitel":"Strojník").join(" a ")} má stejnou hlavní funkci i o dva týdny vedle. Při stejném pokrytí služby a DT se nepodařilo sestavit posádku s lepším střídáním funkcí.</p>}
      <ul>{result.rows.map(row=>{
        const member=service.crew.find(person=>person.memberId===row.memberId && person.roleKey===row.role);
        if (!member) return null;
        return <li key={row.memberId}><strong>{member.role}: {member.name}</strong><br/>
          {hour.format(row.roleHours)} h v roli · {hour.format(row.totalHours)} h celkem{row.plannedHours>0 ? ` · ${hour.format(row.plannedHours)} h plánováno zvlášť` : ""}<br/>
          <small>Kandidátů pro roli: {row.eligibleCount}{result.considerRole && row.lowerRoleHoursCount>0 ? ` · z nich s méně hodinami v roli: ${row.lowerRoleHoursCount}` : ""}. Posuzuje se celá sestava, ne jen pořadí jednotlivců.</small>
        </li>;
      })}</ul>
    </>}
  </details>;
}
