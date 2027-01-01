import test from 'node:test';
import assert from 'node:assert/strict';
import { addCalendarMonths, conditioningAttention, driverDuty, dtDuty, type ConditioningData, type ConditioningMember, type DriverActivityRow, type DtActivityRow } from '../lib/conditioning.ts';

const dtMember:ConditioningMember={id:'dt',name:'Nositel DT',dt:true,canDrive:false};
const driver:ConditioningMember={id:'driver',name:'Strojník',dt:false,canDrive:true};
const dtActivity=(date:string,type:'CONDITIONING'|'INCIDENT'='CONDITIONING'):DtActivityRow=>({id:`dt-${date}-${type}`,memberId:'dt',date,type,cylinderNumber:'',carrierNumber:'',maskNumber:'',incidentReference:'',note:''});
const drive=(date:string,type:'CONDITIONING'|'INCIDENT'='CONDITIONING'):DriverActivityRow=>({id:`drive-${date}-${type}`,memberId:'driver',date,type,vehicle:'CAS',kilometers:type==='INCIDENT'?null:10,incidentReference:'',note:''});

void test('kondiční DT vytvoří termín přesně za tři kalendářní měsíce',()=>assert.equal(dtDuty(dtMember,[dtActivity('2026-08-30')],new Date('2026-09-01T10:00:00Z'))?.due,'2026-11-30'));
void test('neexistující cílový den se uzavře na konec měsíce',()=>assert.equal(addCalendarMonths(new Date('2026-11-30T12:00:00Z'),3).toISOString().slice(0,10),'2027-02-28'));
void test('použití DT při zásahu resetuje tříměsíční interval',()=>assert.equal(dtDuty(dtMember,[dtActivity('2026-08-30'),dtActivity('2026-10-12','INCIDENT')],new Date('2026-10-13T10:00:00Z'))?.due,'2027-01-12'));
void test('bere se vždy nejnovější DT událost',()=>assert.equal(dtDuty(dtMember,[dtActivity('2026-05-01'),dtActivity('2026-08-20')],new Date('2026-09-01T10:00:00Z'))?.last?.date,'2026-08-20'));
void test('člen bez DT se neupozorňuje',()=>assert.equal(dtDuty({...dtMember,dt:false},[],new Date()),null));
void test('DT stav je žlutý do 30 dní a červený po termínu',()=>{assert.equal(dtDuty(dtMember,[dtActivity('2026-06-30')],new Date('2026-09-01T10:00:00Z'))?.status,'warning');assert.equal(dtDuty(dtMember,[dtActivity('2026-05-01')],new Date('2026-09-01T10:00:00Z'))?.status,'expired');});
void test('nositel DT bez historie vyžaduje pozornost',()=>assert.equal(dtDuty(dtMember,[],new Date())?.status,'missing'));
void test('kondiční jízda i jízda k zásahu včas obnoví lhůtu',()=>{const now=new Date('2026-09-15T10:00:00Z');assert.equal(driverDuty(driver,[drive('2026-09-01')],now)?.fulfilled,true);assert.equal(driverDuty(driver,[drive('2026-09-14','INCIDENT')],now)?.fulfilled,true);});
void test('jízda z minulého měsíce je platná v rámci 28 dní',()=>assert.equal(driverDuty(driver,[drive('2026-08-31')],new Date('2026-09-15T10:00:00Z'))?.fulfilled,true));
void test('člen bez oprávnění strojníka se neupozorňuje',()=>assert.equal(driverDuty({...driver,canDrive:false},[],new Date()),null));
void test('člen s více oprávněními se započítá podle canDrive a dt',()=>{const both={...driver,id:'both',dt:true};const data:ConditioningData={members:[both],dtActivities:[],driverActivities:[],warningDays:30};const attention=conditioningAttention(data,new Date('2026-09-15T10:00:00Z'));assert.equal(attention.dt.length,1);assert.equal(attention.drivers.length,1);});
void test('průběžné vyhodnocení používá Europe/Prague na hranici měsíce',()=>assert.equal(driverDuty(driver,[drive('2026-10-01')],new Date('2026-09-30T22:30:00Z'))?.fulfilled,true));

void test('28 a 42 dní přesně, nezávisle na měsíci',()=>{const rides=[drive('2026-12-01')];for(const [date,km] of [['2026-12-28',0],['2026-12-29',10],['2027-01-11',10],['2027-01-12',20]] as const){const d=driverDuty(driver,rides,new Date(date+'T12:00:00Z'));assert.equal(d?.requiredKm,km);assert.equal(d?.nextDue,'2026-12-29');}});
void test('zásah po lhůtě obnoví evidenční interval, historická povinnost zůstane',()=>{const base=drive('2026-12-01'),short={...drive('2026-12-30'),kilometers:9},incident=drive('2027-01-01','INCIDENT');const d=driverDuty(driver,[base,short,incident],new Date('2027-01-02T12:00Z'));assert.equal(d?.requiredKm,0);assert.equal(d?.pendingKm,10);assert.equal(d?.compliant,false);assert.equal(d?.nextDue,'2027-01-29');assert.equal(driverDuty(driver,[base,short,incident],new Date('2027-01-29T12:00Z'))?.requiredKm,10);});
void test('20 km po 42 dnech: 19 nestačí, 20 splní',()=>{const base=drive('2026-11-01'),ride=drive('2026-12-13');assert.equal(driverDuty(driver,[base,{...ride,kilometers:19}],new Date('2026-12-13T12:00Z'))?.requiredKm,20);assert.equal(driverDuty(driver,[base,{...ride,kilometers:20}],new Date('2026-12-13T12:00Z'))?.nextDue,'2027-01-10');});
void test('10 km po 28 dnech splní, Tatra a Scania se započítají společně',()=>{const base={...drive('2026-11-01'),vehicle:'Tatra'},ride={...drive('2026-11-29'),vehicle:'Scania',kilometers:10};assert.equal(driverDuty(driver,[base,ride],new Date('2026-12-01T12:00Z'))?.nextDue,'2026-12-27');});
void test('neověřené vozidlo, budoucí jízda a chybějící údaje nesplní povinnost',()=>{const first=drive('2026-11-01');const rows=[first,{...drive('2026-12-01'),vehicle:'Osobní auto',kilometers:30},{...drive('2026-12-02'),kilometers:null},drive('2027-01-01')];assert.equal(driverDuty(driver,rows,new Date('2026-12-13T12:00Z'))?.requiredKm,20);assert.equal(driverDuty(driver,[],new Date('2026-12-13T12:00Z'))?.status,'missing');});

void test('jízda k zásahu 5 km po 58 dnech, nový termín 27.1.',()=>{const base={...drive('2026-11-02'),kilometers:20},incident={...drive('2026-12-30','INCIDENT'),kilometers:5};const d=driverDuty(driver,[base,incident],new Date('2027-01-01T12:00Z'));assert.equal(d?.fulfilled,true);assert.equal(d?.nextDue,'2027-01-27');assert.equal(d?.pendingKm,20);assert.equal(d?.qualifyingLast?.date,'2026-12-30');assert.equal(driverDuty(driver,[base,incident,{...drive('2027-01-02'),kilometers:20}],new Date('2027-01-02T12:00Z'))?.compliant,true);});
