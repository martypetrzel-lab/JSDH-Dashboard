import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { conditioningDutySummary, type ConditioningData } from '../lib/conditioning.ts';
import { buildMonthlyWhatsAppMessage, buildWhatsAppMessage, createWhatsAppShareUrl, formatCzechDays, hasDamagedUnicode } from '../lib/whatsapp.ts';

const noDuties={dt:[],drivers:[],medical:[],monthLabel:'září 2026'};
const crew=(obligations:Parameters<typeof buildWhatsAppMessage>[0]['obligations']=noDuties)=>({from:'07.09.2026 06:00',to:'14.09.2026 06:00',commander:'Velitel',driver:'Strojník',firefighters:['Hasič A','Hasič B'] as [string,string],dt:['Velitel'],obligations});

void test('WhatsApp zpráva zachová emoji a neobsahuje náhradní otazníky', () => {
  const message = buildWhatsAppMessage({ from:'7. 9. 06:00', to:'13. 9. 06:00 2026', commander:'Bradáč Martin', driver:'Hél Milan', firefighters:['Petržel Martin','ěščřžýáíé'], dt:['Bradáč Martin'], replacements:[{originalName:'Petržel Martin',replacementName:'Hél Milan',from:'8. 9. 06:00',to:'9. 9. 06:00'}], obligations:noDuties });
  const url = createWhatsAppShareUrl(message);
  const decoded = new URL(url).searchParams.get('text');
  assert.ok(message.includes(String.fromCodePoint(0x1f692)));
  assert.ok(message.includes(String.fromCodePoint(0x1f468, 0x200d, 0x1f692)));
  assert.ok(message.includes(String.fromCodePoint(0x1fac1)));
  assert.ok(message.includes(String.fromCodePoint(0x1f4c5)));
  assert.ok(message.includes(String.fromCodePoint(0x2705)));
  assert.ok(message.includes(String.fromCodePoint(0x1f504)));
  assert.ok(message.includes(String.fromCodePoint(0x26a0, 0xfe0f)));
  assert.equal(message.includes(String.fromCodePoint(0xfffd)), false);
  assert.equal(hasDamagedUnicode(message), false);
  for(const text of ['ěščřžýáíé','Petržel','Hél','Bradáč'])assert.ok(message.includes(text));
  assert.equal(decoded, message);
  assert.ok(url.includes('%F0%9F%9A%92'));
  assert.equal(new URL(url).origin,'https://web.whatsapp.com');
});

void test('poškozený Unicode se zachytí před otevřením WhatsApp',()=>assert.equal(hasDamagedUnicode(`text ${String.fromCodePoint(0xfffd)}`),true));

void test('WhatsApp rozliší splněné, chybějící a prošlé DT z existující logiky',()=>{
  const now=new Date('2026-09-10T10:00:00Z');
  const data:ConditioningData={members:[
    {id:'dt-ok',name:'Martin Petržel',dt:true,canDrive:false,medicalValidUntil:'2027-01-01'},
    {id:'dt-missing',name:'Aleš Rykl',dt:true,canDrive:false,medicalValidUntil:'2027-01-01'},
    {id:'dt-expired',name:'Bradáč Martin',dt:true,canDrive:false,medicalValidUntil:'2027-01-01'},
    {id:'system',name:'Poplachový uživatel',dt:true,canDrive:false,medicalValidUntil:null,systemAccount:true},
  ],dtActivities:[
    {id:'a',memberId:'dt-ok',date:'2026-08-12',type:'CONDITIONING',cylinderNumber:'',carrierNumber:'',maskNumber:'',incidentReference:'',note:''},
    {id:'b',memberId:'dt-expired',date:'2026-06-09',type:'INCIDENT',cylinderNumber:'',carrierNumber:'',maskNumber:'',incidentReference:'',note:''},
  ],driverActivities:[],warningDays:30};
  const message=buildWhatsAppMessage(crew(conditioningDutySummary(data,now)));
  assert.match(message,/Splněno:[\s\S]*Martin Petržel – poslední 12\.08\.2026, další do 12\.11\.2026/);
  assert.match(message,/Aleš Rykl – bez záznamu/);
  assert.match(message,/Bradáč Martin – po termínu 1 den \(termín 09\.09\.2026\)/);
  assert.doesNotMatch(message,/Poplachový uživatel/);
});

void test('WhatsApp kondiční jízdy zobrazí oba typy i chybějícího strojníka',()=>{
  const now=new Date('2026-09-10T10:00:00Z');
  const data:ConditioningData={members:[
    {id:'with',name:'Martin Petržel',dt:false,canDrive:true,medicalValidUntil:'2027-01-01'},
    {id:'without',name:'Milan Hél',dt:false,canDrive:true,medicalValidUntil:'2027-01-01'},
    {id:'missing',name:'Aleš Rykl',dt:false,canDrive:true,medicalValidUntil:'2027-01-01'},
    {id:'historic',name:'Historický Strojník',dt:false,canDrive:true,medicalValidUntil:'2027-01-01'},
  ],dtActivities:[],driverActivities:[
    {id:'a',memberId:'with',date:'2026-09-08',type:'CONDITIONING',vehicle:'CAS 40',kilometers:12,incidentReference:'',note:'Odvoz na servis'},
    {id:'b',memberId:'without',date:'2026-09-09',type:'INCIDENT',vehicle:'CAS SCANIA',kilometers:null,incidentReference:'Požár-odpad-ostatní',note:'Dohašení kontejneru'},
    {id:'c',memberId:'historic',date:'2026-08-31',type:'CONDITIONING',vehicle:'CAS',kilometers:10,incidentReference:'',note:''},
    {id:'d',memberId:'historic',date:'2026-09-11',type:'CONDITIONING',vehicle:'Budoucí vozidlo',kilometers:10,incidentReference:'',note:''},
  ],warningDays:30};
  const message=buildWhatsAppMessage(crew(conditioningDutySummary(data,now)));
  assert.match(message,/Kondiční jízdy \(průběžně\):/);
  assert.match(message,/Martin Petržel – poslední jízda 08\.09\.2026 \(CAS 40\) – kondiční jízda, pozn\.: Odvoz na servis, termín 06\.10\.2026/);
  assert.match(message,/Milan Hél – poslední jízda 09\.09\.2026 \(CAS SCANIA\) – jízda k zásahu: Požár-odpad-ostatní, pozn\.: Dohašení kontejneru, termín 07\.10\.2026/);
  assert.match(message,/Nutno řešit před výjezdem:[\s\S]*Aleš Rykl – poslední jízda bez záznamu, ověřit/);
  assert.match(message,/Historický Strojník – poslední jízda 31\.08\.2026 \(CAS\) – kondiční jízda, termín 28\.09\.2026/);
  assert.doesNotMatch(message,/Budoucí vozidlo/);
});

void test('WhatsApp zdravotní zobrazí neplatné, 60 a 1 den do konce, bez záznamu a skryje platné nad 60 dní',()=>{
  const now=new Date('2026-09-10T10:00:00Z');
  const data:ConditioningData={members:[
    {id:'expired-one',name:'Neplatný Jeden',dt:false,canDrive:false,medicalValidUntil:'2026-09-09'},
    {id:'expired-five',name:'Neplatný Více',dt:false,canDrive:false,medicalValidUntil:'2026-09-05'},
    {id:'warning-sixty',name:'Končí Šedesát',dt:false,canDrive:false,medicalValidUntil:'2026-11-09'},
    {id:'warning-one',name:'Končí Zítra',dt:false,canDrive:false,medicalValidUntil:'2026-09-11'},
    {id:'valid',name:'Platný Člen',dt:false,canDrive:false,medicalValidUntil:'2026-11-10'},
    {id:'missing',name:'Bez Prohlídky',dt:false,canDrive:false,medicalValidUntil:null},
  ],dtActivities:[],driverActivities:[],warningDays:30};
  const message=buildWhatsAppMessage(crew(conditioningDutySummary(data,now)));
  assert.match(message,/Neplatný Jeden – po termínu 1 den \(platila do 09\.09\.2026\)/);
  assert.match(message,/Neplatný Více – po termínu 5 dní/);
  assert.match(message,/Končí Šedesát – zbývá 60 dní/);
  assert.match(message,/Končí Zítra – zbývá 1 den/);
  assert.match(message,/Bez Prohlídky – bez záznamu/);
  assert.doesNotMatch(message,/Platný Člen/);
});

void test('WhatsApp oznámí samostatně splněné DT, jízdy a zdravotní prohlídky',()=>{
  const now=new Date('2026-09-10T10:00:00Z');
  const data:ConditioningData={members:[{id:'all',name:'Člen Vpořádku',dt:true,canDrive:true,medicalValidUntil:'2027-01-01'}],dtActivities:[{id:'d',memberId:'all',date:'2026-09-01',type:'CONDITIONING',cylinderNumber:'',carrierNumber:'',maskNumber:'',incidentReference:'',note:''}],driverActivities:[{id:'j',memberId:'all',date:'2026-09-02',type:'CONDITIONING',vehicle:'CAS',kilometers:10,incidentReference:'',note:''}],warningDays:30};
  const message=buildWhatsAppMessage(crew(conditioningDutySummary(data,now)));
  assert.match(message,/Kondice DT: 1\/1 splněno/);
  assert.match(message,/Člen Vpořádku – poslední 01\.09\.2026, další do 01\.12\.2026/);
  assert.match(message,/Kondiční jízdy \(průběžně\): 1\/1 v intervalu/);
  assert.match(message,/Člen Vpořádku – poslední jízda 02\.09\.2026 \(CAS\) – kondiční jízda, termín 30\.09\.2026/);
  assert.match(message,/Zdravotní prohlídky: 1\/1 platných/);
  assert.match(message,/Člen Vpořádku – zbývá 113 dní \(do 01\.01\.2027\)/);
});

void test('WhatsApp řadí blížící se prohlídky od dnešní a stav povinností vyhodnocuje k pražskému datu',()=>{
  const now=new Date('2026-09-10T22:30:00Z');
  const data:ConditioningData={members:[
    {id:'soon',name:'Příští Termín',dt:false,canDrive:false,medicalValidUntil:'2026-09-12'},
    {id:'today',name:'Dnešní Termín',dt:true,canDrive:false,medicalValidUntil:'2026-09-11'},
  ],dtActivities:[
    {id:'future',memberId:'today',date:'2026-09-12',type:'CONDITIONING',cylinderNumber:'',carrierNumber:'',maskNumber:'',incidentReference:'',note:''},
  ],driverActivities:[],warningDays:30};
  const message=buildWhatsAppMessage(crew(conditioningDutySummary(data,now)));
  assert.match(message,/Dnešní Termín – bez záznamu/);
  assert.match(message,/Dnešní Termín – končí dnes \(do 11\.09\.2026\)[\s\S]*Příští Termín – zbývá 1 den/);
});

void test('české skloňování dní rozlišuje 1, 2 a 5',()=>{
  assert.equal(formatCzechDays(1),'1 den');
  assert.equal(formatCzechDays(2),'2 dny');
  assert.equal(formatCzechDays(5),'5 dní');
  assert.equal(formatCzechDays(42),'42 dní');
});

void test('měsíční WhatsApp plán je kompaktní',()=>{const message=buildMonthlyWhatsAppMessage('září 2026',[{from:'07.09.2026',to:'14.09.2026',commander:'Velitel',driver:'Strojník',firefighters:['Hasič A','Hasič B']}]);assert.match(message,/plán služeb září 2026/);assert.match(message,/07\.09–14\.09/);assert.match(message,/V: Velitel/);});
void test('aktualizovaná WhatsApp zpráva obsahuje časové záskoky',()=>{const message=buildWhatsAppMessage({updated:true,from:'07.09.2026 06:00',to:'14.09.2026 06:00',commander:'Velitel',driver:'Strojník',firefighters:['Původní hasič','Hasič B'],dt:['Velitel'],replacements:[{originalName:'Původní hasič',replacementName:'Náhradník',from:'08.09.2026 06:00',to:'09.09.2026 06:00'}]});assert.match(message,/AKTUALIZACE TÝDENNÍ SLUŽBY/);assert.ok(message.includes(`${String.fromCodePoint(0x1f504)} ZÁSKOKY`));assert.match(message,/Původní hasič:/);assert.match(message,/→ Náhradník/);});
void test('WhatsApp nezamlčí nevyřešený záskok potvrzené služby',()=>{const message=buildWhatsAppMessage({from:'14.09.2026 06:00',to:'21.09.2026 06:00',commander:'Velitel',driver:'Strojník',firefighters:['Petržel Martin','Hasič B'],dt:['Velitel'],replacements:[{originalName:'Petržel Martin',replacementName:'Náhradník zatím nebyl nalezen',from:'17.09.2026 06:00',to:'18.09.2026 06:00'}]});assert.match(message,/Petržel Martin:/);assert.match(message,/17\.09\.2026 06:00–18\.09\.2026 06:00 → Náhradník zatím nebyl nalezen/);});
void test('WhatsApp nepoužívá staré dočasné změny funkcí',()=>{const source=readFileSync('lib/whatsapp.ts','utf8');assert.doesNotMatch(source,/temporaryCrews/);});

void test('WhatsApp nepovažuje strojníka po lhůtě za způsobilého jen proto, že má naplánovanou službu',()=>{const data:ConditioningData={members:[{id:'m',name:'Strojník',dt:false,canDrive:true}],dtActivities:[],driverActivities:[{id:'j',memberId:'m',date:'2026-11-01',type:'CONDITIONING',vehicle:'CAS Tatra',kilometers:20,incidentReference:'',note:''}],warningDays:30};const msg=buildWhatsAppMessage(crew(conditioningDutySummary(data,new Date('2026-12-13T12:00:00Z'))));assert.match(msg,/Strojník v rozpisu: před řízením k zásahu absolvovat kondiční jízdu min\. 20 km/);assert.match(msg,/0\/1 v intervalu/);});

void test('nová jízda k zásahu obnoví interval bez upozornění ve WhatsApp',()=>{const data:ConditioningData={members:[{id:'m',name:'Strojník',dt:false,canDrive:true}],dtActivities:[],driverActivities:[{id:'a',memberId:'m',date:'2026-11-02',type:'CONDITIONING',vehicle:'CAS Tatra',kilometers:20,incidentReference:'',note:''},{id:'b',memberId:'m',date:'2026-12-30',type:'INCIDENT',vehicle:'CAS Tatra',kilometers:5,incidentReference:'',note:''}],warningDays:30};const msg=buildWhatsAppMessage(crew(conditioningDutySummary(data,new Date('2027-01-01T12:00Z'))));assert.match(msg,/1\/1 v intervalu/);assert.match(msg,/jízda k zásahu \(označení neuvedeno\), termín 27\.01\.2027/);assert.doesNotMatch(msg,/Strojník v rozpisu: před řízením/)});
