"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

type Report={text:string;status:"future"|"partial"|"closed"};
export function DutyPeriodReportPanel({ year, month }: {year:number;month:number}) {
  const [report,setReport]=useState<Report|null>(null);
  const [error,setError]=useState("");
  const [copy,setCopy]=useState("");
  useEffect(()=>{
    const controller=new AbortController();
    fetch(`/api/statistics/duty-report?year=${year}&month=${month}`,{cache:"no-store",signal:controller.signal})
      .then(async response=>{
        const body=await response.json();
        if(!response.ok)throw Error(body.error);
        if(!controller.signal.aborted)setReport(body as Report);
      }).catch(e=>{if(!controller.signal.aborted)setError(e.message||"Souhrn se nepodařilo načíst.");});
    return ()=>controller.abort();
  },[year,month]);
  const copyText=async()=>{
    if(!report || report.status==="future")return;
    try{await navigator.clipboard.writeText(report.text);setCopy("Zkopírováno.");}
    catch{setCopy("Označte a zkopírujte text přímo z náhledu.");}
  };
  return <section className="statistics-duty-report" aria-label="Souhrn služby">
    <h3>{month?"Měsíční":"Roční"} souhrn</h3>
    <p>Vyberte měsíc pro měsíční zprávu nebo „Celý rok“ pro roční. Text lze zkopírovat; nic se automaticky neodesílá.</p>
    {error?<p role="alert">{error}</p>:report?<><textarea aria-label="Text souhrnu" readOnly value={report.text} rows={Math.min(18,Math.max(7,report.text.split("\n").length+3))}/>
      <div className="record-actions"><Button type="button" onClick={()=>void copyText()} disabled={report.status==="future"}>Kopírovat souhrn</Button><span role="status">{copy}</span></div></>:<p role="status">Načítám souhrn…</p>}
  </section>;
}
