type WhatsAppCrew = {
  from: string;
  to: string;
  commander: string;
  driver: string;
  firefighters: [string, string];
  dt: string[];
  updated?: boolean;
  replacements?: { originalName:string; replacementName:string; from:string; to:string }[];
  obligations?: {
    dt: { name: string; status: 'ok'|'warning'|'expired'|'missing'; last: string|null; due: string|null; days: number|null }[];
    drivers: { name: string; fulfilled: boolean; date: string|null; vehicle: string|null; activityType: 'CONDITIONING'|'INCIDENT'|null; incidentReference: string|null; activityNote: string|null; nextDue: string|null; days: number|null; requiredKm: number|null; pendingKm: number; compliant: boolean; lastRecordedDate: string|null }[];
    medical: { name: string; status: 'ok'|'warning'|'expired'|'missing'; validUntil: string|null; days: number|null }[];
    monthLabel: string;
  };
};

// Znaky vznikají až za běhu. Výsledek tak nezávisí na kódování zdrojového
// souboru, editoru ani na převodu escape sekvencí během sestavení.
const emoji = {
  fireEngine: String.fromCodePoint(0x1f692),
  calendar: String.fromCodePoint(0x1f4c5),
  firefighter: String.fromCodePoint(0x1f468, 0x200d, 0x1f692),
  lungs: String.fromCodePoint(0x1fac1),
  check: String.fromCodePoint(0x2705),
  warning: String.fromCodePoint(0x26a0, 0xfe0f),
  replacement: String.fromCodePoint(0x1f504),
  alert: String.fromCodePoint(0x1f6a8),
  medical: String.fromCodePoint(0x1fa7a),
  cross: String.fromCodePoint(0x274c),
  bullet: String.fromCodePoint(0x2022),
};

export function buildWhatsAppMessage(crew: WhatsAppCrew) {
  const lines = [
    crew.updated ? `${emoji.alert} *AKTUALIZACE TÝDENNÍ SLUŽBY*` : `${emoji.fireEngine} *JSDH NEHVIZDY | TÝDENNÍ SLUŽBA*`,
    '',
    `${emoji.calendar} ${crew.from} – ${crew.to}`,
    '',
    `${emoji.firefighter} Velitel: ${crew.commander}`,
    `${emoji.fireEngine} Strojník: ${crew.driver}`,
    `${emoji.firefighter} Hasič: ${crew.firefighters[0]}`,
    `${emoji.firefighter} Hasič: ${crew.firefighters[1]}`,
    '',
    `${emoji.lungs} Nositelé DT ve službě: ${crew.dt.join(', ') || 'žádní uvedení'}`,
    '',
    `${emoji.check} Posádka 3+1 potvrzena.`,
  ];
  if(crew.replacements?.length){lines.push('',`${emoji.replacement} ZÁSKOKY`);let current='';for(const item of crew.replacements){if(item.originalName!==current){lines.push('',`${item.originalName}:`);current=item.originalName}lines.push(`${item.from}–${item.to} → ${item.replacementName}`)}}
  if (crew.obligations) {
    const assigned=crew.obligations.drivers.find(item=>item.name===crew.driver);
    if(assigned&&!assigned.fulfilled)lines.push('',`${emoji.warning} Strojník v rozpisu: před řízením k zásahu ${assigned.requiredKm?`absolvovat kondiční jízdu min. ${assigned.requiredKm} km`:'ověřit poslední kvalifikovanou jízdu a případně splnit kondiční jízdu'}.`);
    lines.push('', `${emoji.warning} *POVINNOSTI*`);
    appendDtDuties(lines, crew.obligations.dt);
    appendDriverDuties(lines, crew.obligations.drivers);
    appendMedicalDuties(lines, crew.obligations.medical);
  }
  return lines.join('\n');
}

function appendDtDuties(lines:string[],items:NonNullable<WhatsAppCrew['obligations']>['dt']) {
  const fulfilled=items.filter(item=>item.status==='ok'||item.status==='warning');
  const expired=items.filter(item=>item.status==='expired').sort((a,b)=>(a.days??0)-(b.days??0));
  const missing=items.filter(item=>item.status==='missing');
  lines.push('', `${emoji.lungs} *Kondice DT: ${fulfilled.length}/${items.length} splněno*`);
  if(!items.length){lines.push('Žádní nositelé DT v evidenci.');return;}
  if(fulfilled.length){
    lines.push(`${emoji.check} Splněno:`);
    for(const item of fulfilled){
      const recorded=item.last ? `poslední ${formatDue(item.last)}` : 'datum posledního záznamu neuvedeno';
      lines.push(bullet(`${item.name} – ${recorded}${item.due ? `, další do ${formatDue(item.due)}` : ''}`));
    }
  }
  if(expired.length){
    lines.push(`${emoji.warning} Po termínu:`);
    for(const item of expired){
      lines.push(bullet(`${item.name} – po termínu ${formatCzechDays(item.days??0)}${item.due ? ` (termín ${formatDue(item.due)})` : ''}`));
    }
  }
  if(missing.length){
    lines.push(`${emoji.warning} Bez záznamu:`,...missing.map(item=>bullet(`${item.name} – bez záznamu`)));
  }
}

function appendDriverDuties(lines:string[],items:NonNullable<WhatsAppCrew['obligations']>['drivers']) {
  const fulfilled=items.filter(item=>item.fulfilled),missing=items.filter(item=>!item.fulfilled);
  lines.push('',`${emoji.fireEngine} *Kondiční jízdy (průběžně): ${fulfilled.length}/${items.length} v intervalu*`);
  if(!items.length){lines.push('Žádní strojníci v evidenci.');return;}
  const describe=(item:typeof items[number])=>{
    const last=item.date ? `poslední jízda ${formatDue(item.date)}${item.vehicle ? ` (${item.vehicle})` : ''}` : 'poslední jízda bez záznamu';
    const activity=item.activityType==='INCIDENT'?` – jízda k zásahu${item.incidentReference?`: ${item.incidentReference}`:' (označení neuvedeno)'}`:item.activityType==='CONDITIONING'?' – kondiční jízda':'';
    const note=item.activityNote?.trim().replace(/\s+/g,' '); const detail=note?`, pozn.: ${note}`:'';
    const term=item.nextDue?`, termín ${formatDue(item.nextDue)}`:''; const state=item.fulfilled?(item.days===0?'dnes':`zbývá ${formatCzechDays(item.days??0)}`):item.requiredKm?`nutná kondiční jízda min. ${item.requiredKm} km${item.days!==null&&item.days<0?`, po termínu ${formatCzechDays(item.days)}`:''}`:'ověřit poslední řízení; způsobilost nepotvrzena'; return bullet(`${item.name} – ${last}${activity}${detail}${term}, ${state}`);
  };
  if(fulfilled.length)lines.push(`${emoji.check} V intervalu:`,...fulfilled.map(describe));
  if(missing.length)lines.push(`${emoji.warning} Nutno řešit před výjezdem:`,...missing.map(describe));
}

function appendMedicalDuties(lines:string[],items:NonNullable<WhatsAppCrew['obligations']>['medical']) {
  const valid=items.filter(item=>item.status==='ok'||item.status==='warning').sort((a,b)=>(a.days??Infinity)-(b.days??Infinity));
  const expired=items.filter(item=>item.status==='expired').sort((a,b)=>(a.days??0)-(b.days??0));
  const missing=items.filter(item=>item.status==='missing');
  const withinWindow=valid.filter(item=>item.status==='warning');
  const upcoming=withinWindow.length ? withinWindow : valid.filter(item=>item.days===valid[0]?.days);
  lines.push('', `${emoji.medical} *Zdravotní prohlídky: ${valid.length}/${items.length} platných*`);
  if(!items.length){lines.push('Žádní členové v evidenci.');return;}
  if(expired.length){
    lines.push(`${emoji.cross} Po termínu:`);
    for(const item of expired)lines.push(bullet(`${item.name} – po termínu ${formatCzechDays(item.days??0)}${item.validUntil ? ` (platila do ${formatDue(item.validUntil)})` : ''}`));
  }
  if(upcoming.length){
    lines.push(`${emoji.warning} Nejbližší konce platnosti:`);
    for(const item of upcoming){
      const remaining=item.days===0 ? 'končí dnes' : `zbývá ${formatCzechDays(item.days??0)}`;
      lines.push(bullet(`${item.name} – ${remaining}${item.validUntil ? ` (do ${formatDue(item.validUntil)})` : ''}`));
    }
  }
  if(missing.length)lines.push(`${emoji.cross} Bez záznamu:`,...missing.map(item=>bullet(`${item.name} – bez záznamu`)));
}

function bullet(value:string){return`${emoji.bullet} ${value}`}

export function formatCzechDays(value:number){const count=Math.abs(value),label=count===1?'den':count>=2&&count<=4?'dny':'dní';return`${count} ${label}`}

function formatDue(value: string) {
  const [year, month, day] = value.split('-');
  return `${day}.${month}.${year}`;
}

const replacementCharacter = String.fromCodePoint(0xfffd);
export const whatsappUnicodeError = 'Text zprávy obsahuje poškozené Unicode znaky.';

export function hasDamagedUnicode(message: string) {
  return message.includes(replacementCharacter);
}

export function createWhatsAppShareUrl(message: string, destination: 'desktop' | 'mobile' = 'desktop') {
  const url = new URL(destination === 'desktop' ? 'https://web.whatsapp.com/send' : 'https://wa.me/');
  url.searchParams.set('text', message);
  return url.toString();
}

function diagnoseUnicode(message: string) {
  if (process.env.NODE_ENV === 'development') {
    console.table(Array.from(message).map((char) => ({ char, codePoint: char.codePointAt(0)?.toString(16) })));
  }
}

export function shareWhatsAppMessage(message: string) {
  if (hasDamagedUnicode(message)) {
    diagnoseUnicode(message);
    return { ok: false as const, error: whatsappUnicodeError };
  }
  const mobile = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  const url = createWhatsAppShareUrl(message, mobile ? 'mobile' : 'desktop');
  const decoded = new URL(url).searchParams.get('text');
  if (decoded !== message) {
    diagnoseUnicode(message);
    return { ok: false as const, error: 'Text zprávy se při vytváření WhatsApp odkazu změnil.' };
  }
  window.open(url, '_blank', 'noopener,noreferrer');
  return { ok: true as const, url };
}

export async function copyWhatsAppMessage(message: string) {
  if (hasDamagedUnicode(message)) {
    diagnoseUnicode(message);
    return { ok: false as const, error: whatsappUnicodeError };
  }
  await navigator.clipboard.writeText(message);
  return { ok: true as const };
}

export function buildMonthlyWhatsAppMessage(monthLabel:string,services:{from:string;to:string;commander:string;driver:string;firefighters:[string,string]}[]){const lines=[`JSDH Nehvizdy – plán služeb ${monthLabel}`,''];for(const service of services){lines.push(`${service.from.slice(0,5)}–${service.to.slice(0,5)}`);lines.push(`V: ${service.commander}`);lines.push(`S: ${service.driver}`);lines.push(`H: ${service.firefighters[0]}`);lines.push(`H: ${service.firefighters[1]}`,'');}return lines.join('\n').trim();}
