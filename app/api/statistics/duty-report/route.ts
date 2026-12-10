import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminApi } from "@/lib/auth";
import { getPrisma } from "@/lib/prisma";
import { buildDutyPeriodReport, dutyReportPeriod, periodObligations, pragueReportDay } from "@/lib/duty-period-report";

export const runtime="nodejs";
const headers={"Cache-Control":"private, no-store"};
const query=z.object({year:z.coerce.number().int().min(2000).max(2200),month:z.coerce.number().int().min(0).max(12).default(0)});
export async function GET(request:Request){
  if(!(await requireAdminApi()))return NextResponse.json({error:"Nepřihlášený přístup."},{status:401,headers});
  const params=query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if(!params.success)return NextResponse.json({error:"Vyberte platný rok nebo měsíc."},{status:400,headers});
  const {year,month}=params.data, now=new Date(),{from,to}=dutyReportPeriod(year,month);
  if(now<=from)return NextResponse.json(buildDutyPeriodReport(year,month,now,[]),{headers});
  const prisma=getPrisma(), asOf=new Date(Math.min(+now,+to-1));
  const lastDate=new Date(pragueReportDay(asOf)+"T00:00:00.000Z");
  const periodDate=new Date(pragueReportDay(from)+"T00:00:00.000Z");
  const threeMonthsBefore=new Date(Date.UTC(lastDate.getUTCFullYear(),lastDate.getUTCMonth()-3,1));
  const obligations=async()=>{
    if(!month)return undefined;
    const [members,dt,drivers]=await Promise.all([
      prisma.member.findMany({where:{active:true,systemAccount:false},select:{id:true,createdAt:true,dt:true,canDrive:true}}),
      prisma.dtActivity.findMany({where:{date:{gte:threeMonthsBefore,lte:lastDate}},select:{date:true,memberId:true}}),
      prisma.driverActivity.findMany({where:{date:{gte:periodDate,lte:lastDate}},select:{date:true,memberId:true}}),
    ]);
    return periodObligations(members,dt,drivers,asOf);
  };
  try{
    const [weeks,duties]=await Promise.all([
      prisma.weeklyService.findMany({where:{status:"CONFIRMED",weekStart:{lt:new Date(Math.min(+to,+now))},weekEnd:{gt:from}},orderBy:{weekStart:"asc"},select:{
        status:true,weekStart:true,weekEnd:true,
        assignments:{select:{id:true,memberId:true,role:true,dtSnapshot:true}},
        replacements:{select:{id:true,assignmentId:true,replacementMemberId:true,from:true,to:true,valid:true,source:true,replacementMember:{select:{dt:true}}}},
      }}),
      obligations(),
    ]);
    return NextResponse.json(buildDutyPeriodReport(year,month,now,weeks,duties),{headers});
  }catch(error){
    console.error("Duty report could not be calculated",error);
    return NextResponse.json({error:"Souhrn služeb se nepodařilo načíst."},{status:500,headers});
  }
}
