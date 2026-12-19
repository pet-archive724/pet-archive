"use strict";
const APP_VERSION="1.3.40"; // 版本唯一来源：页面、普通/加密备份都引用这里
window.addEventListener("error",e=>{try{const t=document.getElementById("toast");if(t){t.textContent="这一步没成功，数据没丢，再试一次";t.classList.add("show");setTimeout(()=>t.classList.remove("show"),3200);}}catch(_){}});
const $=(s)=>document.querySelector(s), $$=(s)=>[...document.querySelectorAll(s)];
let db={pets:[]}, currentPet=null, photoFilter="", petFilter="", remindPetFilter="", openCourseId=null, searchTimer=null, applyingRemote=false, syncTimer=null, saveTimer=null;
// 主页拍照先选好的宠物；为空时拍照走详情页当前宠物
let pendingPhotoPet=null;
let pendingNewPetName=null; // 添加宠物拍照中：还没建档，拍完才建，取消不留残档
let currentDetailTab="basic"; // 详情子页返回先回档案页，不直接跳主页
let recoveredFromBackup=false, remindersCache=null, remindersCacheDate="", savePending=false, saveFailed=false;
let undoTimer=null, undoRestore=null, justSavedPetId=null, justSavedTimer=null, profileSnapshot="";
const completingKeys=new Set();
const daysCache=new Map();
// 非首屏页面（提醒/备份/详情）先放模板里，第一次点开才建 DOM 并绑事件；
// 首屏只建宠物列表，少占内存、少拖整机切换。模板内容不渲染、不占布局。
const builtViews=new Set(["pets"]);
function ensureView(name){
  if(builtViews.has(name))return;
  const tpl=document.getElementById("tpl-"+name);
  if(!tpl)return;
  document.querySelector("main").appendChild(tpl.content.cloneNode(true));
  tpl.remove();
  builtViews.add(name);
  if(name==="remind"){bindRemind();initEmergency();initNotify();}
  else if(name==="sync"){initSync();initBackup();}
  else if(name==="detail"){bindDetail();initPhoto();initIllness();}
  else if(name==="settings"){initSettings();}
}
function viewEl(id){return document.getElementById(id);}
const RECORD_KEYS=["vaccines","deworms","meds","visits","surgeries","weights","photos","cares","breedings","illnesses","custom_reminders","daily_logs","supplies","purchases","food_logs","behavior_logs","insurances","claims","lost_events","documents"];
// 1.3.25 医疗报告照片分类：导出医疗档案时带上这些（加旧的就诊/证件/疫苗本）
const REPORT_CATEGORIES=["血常规","生化","影像","诊断报告","手术资料","疫苗证明"];
function isReportPhoto(a){return REPORT_CATEGORIES.includes(a.category||"")||["就诊","证件","疫苗本"].includes(a.category||"");}
// 过敏/病史确认标记：confirmed=兽医确诊，unconfirmed=主人自记未确认，空=未标注（旧数据自动兼容）
function confirmLabel(v){return v==="confirmed"?"已确认（兽医确诊）":v==="unconfirmed"?"未确认（主人自记）":"";}
function confirmBadge(v){const t=confirmLabel(v);return t?`<span class="confirm-badge ${v==="confirmed"?"yes":"no"}">${t}</span>`:"";}
// 照片关联：link_type/link_id 新字段，旧的 illness_id 继续认
function photoLink(pet,a){
  if(!pet||!a)return null;
  const type=a.link_type||(a.illness_id?"illness":"");
  const id=Number(a.link_id||a.illness_id||0);
  if(!type||!id)return null;
  if(type==="visit"){const v=(pet.visits||[]).find(x=>x.id===id);return v?{type,label:`关联就诊：${fmtDate(v.date)}${v.reason?" · "+v.reason:""}${v.hospital?" · "+v.hospital:""}`}:{type,label:"关联的就诊记录已删除"};}
  if(type==="illness"){const c=(pet.illnesses||[]).find(x=>x.id===id);return c?{type,label:`关联疗程：${c.title}（${c.status||"治疗中"}）`}:{type,label:"关联的疗程已删除"};}
  if(type==="surgery"){const r=(pet.surgeries||[]).find(x=>x.id===id);return r?{type,label:`关联手术：${fmtDate(r.date)} · ${r.name||""}`}:{type,label:"关联的手术记录已删除"};}
  return null;
}
function parsePhotoLink(v){const m=String(v||"").match(/^(visit|illness|surgery):(\d+)$/);return m?{link_type:m[1],link_id:Number(m[2])}:{link_type:"",link_id:""};}
function photoLinkValue(a){const t=a.link_type||(a.illness_id?"illness":"");const id=a.link_id||a.illness_id||"";return t&&id?`${t}:${id}`:"";}
function safeId(v,seen){
  let id=Number(v);
  if(!Number.isFinite(id)||id<=0||seen.has(id)) id=uid()+seen.size;
  seen.add(id);return id;
}
// 导入/同步/本机数据都过一遍：编号强制数字、照片只认图片 data URL，
// 防止坏数据或恶意备份把脚本塞进页面（页面握有原生桥，必须防注入）。
const MAX_PHOTO_DATA_URL=3*1024*1024; // 照片 data URL 上限，校验与清洗共用同一条规则
let lastSanitizeReport={invalidPhotos:0,oversizedPhotos:0};
function photoDataUrlProblem(u){
  if(typeof u!=="string")return "invalid";
  const ok=["data:image/jpeg;base64,","data:image/png;base64,","data:image/webp;base64,","data:image/gif;base64,"]
    .some(pref=>u.startsWith(pref));
  if(!ok||u.includes('"')||u.includes("<")||u.includes(">")||u.includes("'"))return "invalid";
  if(u.length>MAX_PHOTO_DATA_URL)return "oversized";
  return "";
}
function sanitizePets(pets){
  lastSanitizeReport={invalidPhotos:0,oversizedPhotos:0};
  if(!Array.isArray(pets))return[];
  const seen=new Set();
  return pets.filter(x=>x&&typeof x==="object").map(pet=>{
    pet.id=safeId(pet.id,seen);
    for(const k of RECORD_KEYS){
      if(!Array.isArray(pet[k])){pet[k]=[];continue;}
      const rseen=new Set();
      pet[k]=pet[k].filter(r=>r&&typeof r==="object").map(r=>{r.id=safeId(r.id,rseen);return r;});
    }
    // 超限照片不静默删除：原样保留（导入预览会明示并由用户确认），只计数提醒；
    // 格式损坏/带注入字符的才剔除，同样计数，导入预览和启动提示都会明说。
    pet.photos=pet.photos.filter(a=>{
      const problem=photoDataUrlProblem(a.data_url);
      if(problem==="oversized"){lastSanitizeReport.oversizedPhotos++;return true;}
      if(problem==="invalid"){lastSanitizeReport.invalidPhotos++;return false;}
      return true;
    });
    for(const c of pet.illnesses){
      for(const k of ["symptoms","meds","visits"]){
        if(!Array.isArray(c[k])){c[k]=[];continue;}
        const s=new Set();
        c[k]=c[k].filter(r=>r&&typeof r==="object").map(r=>{r.id=safeId(r.id,s);return r;});
      }
    }
    return pet;
  });
}
function applyLoaded(p){
  if(!p||!Array.isArray(p.pets))return false;
  remindersCache=null;
  db=p;db.pets=sanitizePets(db.pets);
  if(!db.emergency||typeof db.emergency!=="object")db.emergency={vet:"",vet_phone:"",name:"",phone:""};
  if(!db._sync||typeof db._sync!=="object")db._sync={server:"",username:"",token:"",auto:false,version:0,dirty:false,lastSync:""};
  if(!db._notify||typeof db._notify!=="object")db._notify={enabled:false,advanceDays:0};
  if(!db._photo||typeof db._photo!=="object")db._photo={saveToAlbum:true}; // 默认同时存相册：队长问过为什么相册找不到，默认开免得再找不到
  if(!db._backup||typeof db._backup!=="object")db._backup={lastExportAt:""};
  return true;
}
function loadDb(){
  const raw=window.AndroidStorage?window.AndroidStorage.load():localStorage.getItem("petPersonalDb");
  if(raw){
    try{ if(applyLoaded(JSON.parse(raw)))return; }catch(e){}
    // 主数据损坏：依次试三份自动备份，别直接清空覆盖
    for(let i=0;i<3;i++){
      try{
        const bak=window.AndroidStorage
          ?(window.AndroidStorage.loadBackupIndex
            ?window.AndroidStorage.loadBackupIndex(i)
            :(i===0&&window.AndroidStorage.loadBackup?window.AndroidStorage.loadBackup():""))
          :"";
        if(bak&&applyLoaded(JSON.parse(bak))){recoveredFromBackup=true;return;}
      }catch(e){}
    }
  }
  applyLoaded({pets:[]});
}
function showSaveError(){
  const bar=$("#saveErrorBar");if(bar)bar.hidden=false;
  const hint=$("#saveHint");if(hint)hint.textContent="保存失败，修改还没存上";
}
function hideSaveError(){
  const bar=$("#saveErrorBar");if(bar)bar.hidden=true;
}
function flushSave(){
  // 没改动就别整库序列化+写盘（切后台每次都跑是整机卡顿来源之一）
  if(!savePending)return true;
  clearTimeout(saveTimer);saveTimer=null;
  let ok=false;
  try{
    const raw=JSON.stringify(db);
    if(window.AndroidStorage) ok=window.AndroidStorage.save(raw)!==false;
    else{localStorage.setItem("petPersonalDb",raw);ok=true;}
  }catch(e){ok=false;}
  if(ok){
    savePending=false;
    if(saveFailed){saveFailed=false;hideSaveError();toast("已重新保存成功");}
    scheduleNotifications();
    return true;
  }
  // 保存失败：保留待保存状态并明确提示，不能假装已保存
  savePending=true;
  if(!saveFailed){saveFailed=true;toast("保存失败！修改还没存上，检查手机存储空间");}
  showSaveError();
  return false;
}
function saveDb(markDirty=true){
  remindersCache=null;
  if(markDirty&&!applyingRemote&&db._sync){db._sync.dirty=true;scheduleAutoSync();}
  savePending=true;
  clearTimeout(saveTimer);saveTimer=setTimeout(flushSave,700);
}
window.__flushSave=flushSave;
document.addEventListener("visibilitychange",()=>{if(document.hidden&&saveTimer)flushSave();});
window.addEventListener("pagehide",()=>{if(saveTimer)flushSave();});
function esc(v){return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
let toastTimer=null;
function toast(m,ms,onClick){const e=$("#toast");e.textContent=m;e.classList.add("show");e.classList.toggle("clickable",!!onClick);e.onclick=onClick?()=>{e.classList.remove("show");onClick();}:null;clearTimeout(toastTimer);toastTimer=setTimeout(()=>{e.classList.remove("show");e.classList.remove("clickable");e.onclick=null;},ms||2600);}
// 删除撤销：8 秒内可恢复，误删不用靠备份
function showUndo(message,restore){
  const bar=$("#undoBar");if(!bar){toast(message);return;}
  $("#undoText").textContent=message;
  undoRestore=restore;bar.hidden=false;
  clearTimeout(undoTimer);
  undoTimer=setTimeout(()=>{bar.hidden=true;undoRestore=null;},8000);
}
function hideUndo(){const bar=$("#undoBar");if(bar)bar.hidden=true;clearTimeout(undoTimer);undoRestore=null;}
function fmt(v){if(!v)return"未填";const d=new Date(v);return isNaN(d)?v:d.toLocaleString("zh-CN",{hour12:false});}
function pad2(n){return String(n).padStart(2,"0");}
function fmtDate(v){if(!v)return"未填";const d=new Date(v+"T00:00:00");return isNaN(d)?v:`${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`;}
function todayStr(){const d=new Date();return `${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`;}
function nowIso(){return new Date().toISOString();}
function uid(){return Date.now()*1000+Math.floor(Math.random()*1000);}
function findPet(id){return db.pets.find(p=>p.id===id);}
function ageText(p){
  if(p.birth_date){
    const b=new Date(p.birth_date+"T00:00:00");
    // 离世后年龄停在离世那天，不再随时间往上长
    const end=p.deceased_date?new Date(p.deceased_date+"T00:00:00"):new Date();
    if(!isNaN(b)&&!isNaN(end)&&b<=end){
      let months=(end.getFullYear()-b.getFullYear())*12+(end.getMonth()-b.getMonth());
      if(end.getDate()<b.getDate())months--;
      let text;
      if(months<1){const days=Math.floor((end-b)/86400000);text=days<=0?"出生当天":days+"天";}
      else if(months<12)text=months+"个月";
      else{const y=Math.floor(months/12), m=months%12;text=m?`${y}岁${m}个月`:`${y}岁`;}
      // 成长阶段随年龄自动变（只给猫狗套，兔仓鼠鸟鱼寿命差太多不硬套）
      if(!p.deceased_date&&(p.species==="猫"||p.species==="狗"))
        text+=" · "+(months<12?"幼年":months<84?"成年":"老年");
      return text;
    }
  }
  return p.age_text||"";
}
function daysSince(dateStr){const n=daysUntil(dateStr);return n===null?null:-n;}
function daysUntil(dateStr){
  if(!dateStr)return null;
  const key=todayStr()+"|"+dateStr;
  if(daysCache.has(key))return daysCache.get(key);
  const t=new Date(todayStr()+"T00:00:00"), d=new Date(dateStr+"T00:00:00");
  const v=isNaN(d)?null:Math.round((d-t)/86400000);
  if(daysCache.size>500)daysCache.clear();
  daysCache.set(key,v);return v;
}
function dueBadge(dateStr){
  const n=daysUntil(dateStr);
  if(n===null)return"";
  if(n<0)return`<span class="badge over">已过期 ${-n} 天</span>`;
  if(n===0)return`<span class="badge warn">就是今天</span>`;
  if(n<=7)return`<span class="badge warn">还有 ${n} 天</span>`;
  if(n<=30)return`<span class="badge">还有 ${n} 天</span>`;
  return`<span class="badge gray">还有 ${n} 天</span>`;
}
function roundKg(kg){return Math.round(kg*1000)/1000;}
function fmtKg(kg){return String(Math.round(kg*100)/100);}
function foodAuto(p){return !p||!(p.food_auto_deduct===false||p.food_auto_deduct==="false"||p.food_auto_deduct===0);}
function foodState(p,onDate){
  if(!p||p.food_stock_kg===""||p.food_stock_kg===null||p.food_stock_kg===undefined)return null;
  const daily=Number(p.food_daily_g), baseStock=Number(p.food_stock_kg);
  if(!Number.isFinite(baseStock)||baseStock<0)return null;
  const today=onDate||todayStr(), auto=foodAuto(p);
  const baseDate=/^\d{4}-\d{2}-\d{2}$/.test(p.food_stock_date||"")?p.food_stock_date:today;
  const elapsed=auto?Math.max(0,Math.round((new Date(today+"T00:00:00")-new Date(baseDate+"T00:00:00"))/86400000)):0;
  const hasDaily=Number.isFinite(daily)&&daily>0;
  const currentGrams=Math.max(0,baseStock*1000-(hasDaily?elapsed*daily:0));
  const daysLeft=hasDaily?Math.floor(currentGrams/daily):null;
  return {daily:hasDaily?daily:0,baseStock,baseDate,elapsed,auto,currentKg:roundKg(currentGrams/1000),
    daysLeft,date:hasDaily?addDays(today,daysLeft):""};
}
function foodRunout(p){
  const s=foodState(p);
  return s&&s.daily?s:null;
}
function addFoodStock(p,addedKg){
  const added=Number(addedKg);
  if(!Number.isFinite(added)||added<=0)return false;
  const current=foodState(p)?.currentKg||0;
  p.food_stock_kg=String(roundKg(current+added));
  p.food_stock_date=todayStr();
  return true;
}
function addDays(dateStr,n){const d=new Date(dateStr+"T00:00:00");d.setDate(d.getDate()+n);return `${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`;}
function medSlots(times){return ["上午","中午","晚上","睡前"].slice(0,Math.max(1,Math.min(4,Number(times)||1)));}
function courseMedsToday(course){
  const out=[];if(!course||course.status==="痊愈")return out;
  for(const m of course.meds||[]){
    const start=m.start_date||course.start_date||todayStr();
    const end=addDays(start,(Number(m.days)||1)-1);
    if(todayStr()<start||todayStr()>end)continue;
    const slots=medSlots(m.times_per_day);
    const done=(m.checks&&m.checks[todayStr()])||[];
    out.push({med:m,slots,done,left:slots.filter(s=>!done.includes(s))});
  }
  return out;
}
function nextAnnual(dateStr,doneYear){
  if(!dateStr)return null;
  const d=new Date(dateStr+"T00:00:00");if(isNaN(d))return null;
  const today=new Date(todayStr()+"T00:00:00");
  let year=today.getFullYear();
  const occ=y=>{const o=new Date(y,d.getMonth(),d.getDate());return o;};
  // 2月29日生日在平年落到3月1日，属可接受偏差
  if(occ(year)<today)year++;
  if(Number(doneYear)===year)year++;
  const o=occ(year);
  return {date:`${o.getFullYear()}-${pad2(o.getMonth()+1)}-${pad2(o.getDate())}`,years:year-d.getFullYear()};
}
function collectReminders(){
  // 跨天自动失效：年龄/倒计时/粮库存/疗程今日药都按今天重算，不靠手动刷新
  if(remindersCache&&remindersCacheDate===todayStr())return remindersCache;
  const out=[];
  for(const p of db.pets){
    for(const r of p.vaccines||[]) if(r.next_date) out.push({pet:p,kind:"疫苗",tab:"health",key:"vaccines",recId:r.id,name:r.name,next_date:r.next_date});
    for(const r of p.deworms||[]) if(r.next_date) out.push({pet:p,kind:"驱虫",tab:"health",key:"deworms",recId:r.id,name:r.name,next_date:r.next_date});
    for(const r of p.meds||[]) if(r.next_date&&medStatusOf(r)!=="已停药"&&medStatusOf(r)!=="已完成") out.push({pet:p,kind:"喂药",tab:"health",key:"meds",recId:r.id,name:r.name+(r.dose?" · "+r.dose:""),next_date:r.next_date});
    for(const r of p.cares||[]) if(r.next_date) out.push({pet:p,kind:"护理",tab:"daily",key:"cares",recId:r.id,name:r.kind,next_date:r.next_date});
    for(const r of p.breedings||[]) if(r.due_date) out.push({pet:p,kind:r.kind==="怀孕"?"预产":"繁殖",tab:"daily",key:"breedings",recId:r.id,name:r.kind+(r.note?" · "+r.note:""),next_date:r.due_date});
    for(const c of p.illnesses||[]){
      if(c.status==="痊愈")continue;
      for(const t of courseMedsToday(c)) if(t.left.length)
        out.push({pet:p,kind:"今日吃药",tab:"illness",key:"illnessMed",courseId:c.id,recId:t.med.id,
          name:`${c.title} · ${t.med.name}${t.med.dose?" "+t.med.dose:""}（还剩${t.left.join("、")}）`,next_date:todayStr()});
      for(const v of c.visits||[]) if(v.next_date)
        out.push({pet:p,kind:"复诊",tab:"illness",key:"illnessVisit",courseId:c.id,recId:v.id,
          name:`${c.title}${v.hospital?" · "+v.hospital:""}`,next_date:v.next_date});
    }
    if(p.neuter_plan_date&&p.neutered!=="已绝育") out.push({pet:p,kind:"绝育计划",tab:"basic",key:"neuter",name:"计划绝育",next_date:p.neuter_plan_date});
    if(p.checkup_next_date) out.push({pet:p,kind:"体检",tab:"health",key:"checkup",name:"定期体检"+(p.checkup_interval_days?"（每"+p.checkup_interval_days+"天）":""),next_date:p.checkup_next_date});
    for(const r of p.custom_reminders||[]) if(r.date) out.push({pet:p,kind:"自定义",tab:"health",key:"custom_reminders",recId:r.id,name:r.title+(Number(r.interval_days)>0?"（每"+r.interval_days+"天）":""),next_date:r.date});
    const bday=nextAnnual(p.birth_date,p._birthday_done_year);
    if(bday&&daysUntil(bday.date)<=30) out.push({pet:p,kind:"生日",tab:"basic",key:"birthday",name:bday.years+"岁生日",next_date:bday.date});
    const adopt=nextAnnual(p.adopt_date,p._adopt_done_year);
    if(adopt&&daysUntil(adopt.date)<=30) out.push({pet:p,kind:"纪念日",tab:"basic",key:"adopt",name:"到家"+adopt.years+"周年",next_date:adopt.date});
    const fr=foodRunout(p);
    if(fr&&fr.daysLeft!==null&&fr.daysLeft<=14) out.push({pet:p,kind:"粮库存",tab:"daily",key:"food",name:`${p.food_name||"主粮"}快吃完了（当前约剩 ${fmtKg(fr.currentKg)} 公斤，还能吃 ${fr.daysLeft} 天）`,next_date:fr.date});
  }
  remindersCache=out.sort((a,b)=>a.next_date.localeCompare(b.next_date));remindersCacheDate=todayStr();
  return remindersCache;
}
function petNextDue(p){
  const list=collectReminders().filter(r=>r.pet.id===p.id);
  return list.length?list[0]:null;
}

let homeFeedKey="";
function renderHomeFeed(reminders){
  const feed=$("#homeFeed");if(!feed)return;
  feed.hidden=!db.pets.length;
  if(!db.pets.length){homeFeedKey="";return;}
  const key=todayStr()+"|"+db.pets.map(p=>p.id+":"+(p.updated_at||"")+":"+(p.photos||[]).length).join(",");
  if(key===homeFeedKey)return;
  homeFeedKey=key;
  const soon=reminders.filter(r=>{const n=daysUntil(r.next_date);return n!==null&&n<=7;}).slice(0,3);
  const icons={"疫苗":"💉","驱虫":"🪱","喂药":"💊","护理":"🛁","预产":"🍼","繁殖":"💛","今日吃药":"💊","复诊":"🏥","绝育计划":"✂️","粮库存":"🍚","体检":"🩺","自定义":"📌","生日":"🎂","纪念日":"💛"};
  $("#homeToday").innerHTML=soon.length?soon.map(r=>`<button type="button" class="today-item" data-home-pet="${r.pet.id}" data-home-tab="${r.tab}" data-home-course="${r.courseId||""}">
    <span class="t-icon">${icons[r.kind]||"🔔"}</span>
    <span class="t-main"><b>${esc(r.pet.name)} · ${esc(r.kind)}：${esc(r.name)}</b><span>${esc(fmtDate(r.next_date))}</span></span>
    ${dueBadge(r.next_date)}</button>`).join("")
    :`<div class="today-empty">☀️ 这几天没啥要操心的，陪它们玩一会儿吧。</div>`;
}
function loadPets(){
  const q=$("#searchInput").value.trim().toLowerCase();
  const reminders=collectReminders();
  let pets=db.pets.filter(p=>{
    if(petFilter==="due"&&!reminders.some(r=>r.pet.id===p.id&&daysUntil(r.next_date)<=30))return false;
    if(petFilter==="sick"&&!(p.illnesses||[]).some(c=>c.status!=="痊愈"))return false;
    if(petFilter&&petFilter!=="due"&&petFilter!=="sick"&&p.species!==petFilter)return false;
    return !q||[p.name,p.species,p.breed,p.color,p.allergy,p.vet_name,p.personality,p.adopt_source].join(" ").toLowerCase().includes(q);
  }).sort((a,b)=>String(b.updated_at).localeCompare(String(a.updated_at)));
  const lastExp=db._backup&&db._backup.lastExportAt;
  const expStale=db.pets.length&&(!lastExp||Date.now()-new Date(lastExp).getTime()>30*86400000);
  $("#listHint").textContent=db.pets.length?`共 ${pets.length} 只${pets.length!==db.pets.length?"（已筛选）":""} · 数据保存在这台手机上${expStale?" · ⚠️ 还没备份或备份太久，去备份页导出一份，卸载会丢数据":""}`:"";
  renderHomeFeed(reminders);
  $("#emptyState").hidden=db.pets.length!==0;
  // 1.3.28 一只宠物一个入口：卡片之外每只一条直达按钮，靠前一眼看到，点直达详情
  $("#petEntryRow").innerHTML=db.pets.map(p=>{
    const lostNow=(p.lost_events||[]).find(c=>c.status==="走失中");
    const icon=p.species==="猫"?"🐱":p.species==="狗"?"🐶":p.species==="兔子"?"🐰":p.species==="仓鼠"?"🐹":p.species==="鸟"?"🐦":p.species==="鱼"?"🐠":"🐾";
    const sub=lostNow?"🚨 走失中，点开看档案":([p.species,p.breed,ageText(p)].filter(Boolean).join(" · ")||"点开看档案");
    return `<button type="button" class="pet-entry" data-pet-entry="${p.id}">
      <span class="pe-icon">${icon}</span>
      <span class="pe-text"><b>进入${esc(p.name)}档案</b><small>${esc(sub)}</small></span>
      <span class="hs-go">›</span></button>`;
  }).join("");
  $("#petList").innerHTML=(db.pets.length&&!pets.length?`<p class="hint" style="text-align:center;padding:24px">没找到符合的宠物，换个词或分类试试。</p>`:"")
    +pets.map(p=>{
    const due=reminders.find(r=>r.pet.id===p.id);
    const sick=(p.illnesses||[]).find(c=>c.status!=="痊愈");const lostNow=(p.lost_events||[]).find(c=>c.status==="走失中");
    return `<button class="case-card${p.id===justSavedPetId?" just-saved":""}" type="button" data-pet-id="${p.id}">
    <span class="case-body">
    <span class="case-head"><h2>${esc(p.name)}</h2><span class="badge">${esc(p.species||"宠物")}</span>${p.id===justSavedPetId?`<span class="badge saved-badge">✓ 刚保存</span>`:""}${lostNow?`<span class="badge over">🚨 走失中</span>`:""}${sick?`<span class="badge over">${esc(sick.status||"治疗中")} · ${esc(sick.title)}</span>`:""}${due?dueBadge(due.next_date):""}<span class="case-go">›</span></span>
    <span class="case-meta">${esc([p.breed,p.sex,ageText(p),p.weight_kg?p.weight_kg+" kg":"",p.neutered].filter(Boolean).join(" · ")||"档案未填全，点进来补")}</span>
    <span class="case-next">${due?`🔔 下次${due.kind}：${esc(due.name)} · ${esc(fmtDate(due.next_date))}`:"☀️ 暂无待提醒事项"}${(p.photos||[]).length?` · 📷 ${(p.photos||[]).length} 张照片`:""}</span>
    </span></button>`;}).join("");
  if(justSavedPetId){
    const card=document.querySelector(`[data-pet-id="${justSavedPetId}"]`);
    if(card)card.scrollIntoView({block:"center"});
  }
}
function loadReminders(){
  const all=collectReminders();
  // 1.3.25 待办按宠物筛选：只列有待办的宠物，筛选的宠物没了就自动回全部
  if(remindPetFilter&&!db.pets.some(p=>p.id===Number(remindPetFilter)))remindPetFilter="";
  const chipsBox=viewEl("remindPetFilter");
  if(chipsBox){
    const ids=[...new Set(all.map(r=>r.pet.id))];
    chipsBox.innerHTML=db.pets.length>1&&ids.length
      ?`<button type="button" data-remind-filter="" class="${remindPetFilter?"":"active"}">全部宠物</button>`
        +ids.map(id=>{const pet=findPet(id);return pet?`<button type="button" data-remind-filter="${id}" class="${Number(remindPetFilter)===id?"active":""}">${esc(pet.name)}</button>`:"";}).join("")
      :"";
    chipsBox.hidden=!chipsBox.innerHTML;
  }
  const list=remindPetFilter?all.filter(r=>r.pet.id===Number(remindPetFilter)):all;
  const overdue=list.filter(r=>daysUntil(r.next_date)<0).length;
  const soon=list.filter(r=>{const n=daysUntil(r.next_date);return n>=0&&n<=30;}).length;
  const filterPet=remindPetFilter?findPet(Number(remindPetFilter)):null;
  $("#remindHint").textContent=list.length?`${filterPet?filterPet.name+" · ":""}共 ${list.length} 项${overdue?` · 已过期 ${overdue} 项`:""}${soon?` · 30天内 ${soon} 项`:""} · 点卡片查看，点完成自动排下次`
    :(all.length?"这只宠物暂时没有待提醒的事，点上面“全部宠物”看全部":"");
  $("#remindEmpty").hidden=all.length!==0;
  $("#remindList").innerHTML=list.map((r,i)=>`<div class="remind-card" data-remind-pet="${r.pet.id}" data-remind-tab="${r.tab}" data-remind-course="${r.courseId||""}">
    <span class="avatar">${esc((r.pet.name||"?").slice(0,1))}</span>
    <span class="remind-main"><h3>${esc(r.pet.name)} · ${esc(r.kind)}：${esc(r.name)}</h3>
    <span class="case-meta">${esc(fmtDate(r.next_date))}</span></span>
    ${dueBadge(r.next_date)}
    <button type="button" class="done-btn" data-done="${i}">完成</button></div>`).join("");
  $$("[data-done]").forEach(b=>b.addEventListener("click",e=>{e.stopPropagation();completeReminder(list[Number(b.dataset.done)]);}));
}
async function completeReminder(r){
  const p=r.pet;ensureArrays(p);
  // 防重复点：同一条提醒处理中（等弹窗）时再点直接忽略
  const guardKey=p.id+"|"+r.key+"|"+(r.courseId||"")+"|"+(r.recId||"");
  if(completingKeys.has(guardKey))return;
  completingKeys.add(guardKey);
  try{await completeReminderInner(r,p);}finally{completingKeys.delete(guardKey);}
}
async function completeReminderInner(r,p){
  if(r.key==="illnessMed"){
    const c=(p.illnesses||[]).find(x=>x.id===r.courseId);
    const m=c&&(c.meds||[]).find(x=>x.id===r.recId);
    if(m){m.checks=m.checks||{};m.checks[todayStr()]=medSlots(m.times_per_day);}
    toast("今天的药已打卡");
  }else if(r.key==="illnessVisit"){
    const c=(p.illnesses||[]).find(x=>x.id===r.courseId);
    const v=c&&(c.visits||[]).find(x=>x.id===r.recId);
    if(v)v.next_date="";
    toast("复诊已完成，去疗程里记这次结果");
  }else if(r.key==="neuter"){
    p.neutered="已绝育";p.neuter_plan_date="";toast("已标记绝育完成");
  }else if(r.key==="food"){
    const current=foodState(p)?.currentKg||0;
    const kg=await showModal({title:"补粮了？",text:`当前约剩 ${fmtKg(current)} 公斤。填这次新买了多少公斤，会叠加到当前剩余上。`,input:true,inputType:"number",label:"新补粮（kg）",placeholder:"如 5",okText:"叠加保存"});
    if(kg===null)return;
    if(!addFoodStock(p,kg)){toast("补粮公斤数要大于 0");return;}
    toast(`已叠加，当前约剩 ${fmtKg(foodState(p).currentKg)} 公斤`);
  }else if(r.key==="checkup"){
    const interval=Number(p.checkup_interval_days)>0?Number(p.checkup_interval_days):365;
    p.checkup_last_date=todayStr();p.checkup_next_date=addDays(todayStr(),interval);
    toast(`体检已完成，下次 ${fmtDate(p.checkup_next_date)}`);
    if(currentPet===p)fillCheckupForm();
  }else if(r.key==="birthday"){
    p._birthday_done_year=Number(r.next_date.slice(0,4));toast("生日快乐，今年的不再提醒");
  }else if(r.key==="adopt"){
    p._adopt_done_year=Number(r.next_date.slice(0,4));toast("到家纪念日快乐，今年的不再提醒");
  }else if(r.key==="custom_reminders"){
    const rec=(p.custom_reminders||[]).find(x=>x.id===r.recId);if(!rec)return;
    const interval=Number(rec.interval_days)||0;
    if(interval>0){rec.date=addDays(r.next_date<todayStr()?todayStr():r.next_date,interval);toast(`已完成，下次 ${fmtDate(rec.date)}`);}
    else{p.custom_reminders=p.custom_reminders.filter(x=>x.id!==rec.id);toast("已完成，这条提醒删掉了");}
    if(currentPet===p)renderCustomReminders();
  }else if(r.key==="breedings"){
    const rec=p.breedings.find(x=>x.id===r.recId);if(rec)rec.due_date="";toast("已处理");
  }else{
    const rec=(p[r.key]||[]).find(x=>x.id===r.recId);if(!rec)return;
    // 旧提醒已处理过（下次日期已清或已变）就不再重复生成
    if(!rec.next_date||rec.next_date!==r.next_date){toast("这条已经处理过了");loadReminders();return;}
    let interval=Number(rec.cycle_days)>0?Number(rec.cycle_days):null;
    if(!interval&&rec.date&&rec.next_date)interval=Math.round((new Date(rec.next_date)-new Date(rec.date))/86400000);
    let next="";
    if(interval&&interval>=7&&interval<=730)next=addDays(todayStr(),interval);
    else if(r.key==="vaccines")next=addDays(todayStr(),365);
    else if(r.key==="deworms")next=addDays(todayStr(),90);
    else{
      const v=await showModal({title:"下次日期",text:"选下次日期，不选就只记这次。",input:true,inputType:"date",label:"下次日期",okText:"保存",allowEmpty:true});
      if(v===null)return;next=v||"";
    }
    const copy=Object.assign({},rec,{id:uid(),date:todayStr(),next_date:next});
    // 清掉旧记录的下次日期，旧提醒随之消失，只保留新排的下次
    rec.next_date="";
    p[r.key].push(copy);
    toast(next?`已完成，下次 ${fmtDate(next)}`:"已完成");
  }
  p.updated_at=nowIso();saveDb();loadReminders();
}
const TITLES={pets:["宠物档案","一宠一档 · 本地优先"],remind:["提醒","疫苗 · 绝育 · 粮库存 · 紧急联系"],sync:["备份","不用注册 · 数据在这台手机上"],settings:["总设置","开关都在这 · 改了各处跟着变"]};
function showTab(name){
  currentPet=null;currentDetailTab="basic";
  if(name==="remind"||name==="sync"||name==="settings")ensureView(name);
  const dv=viewEl("detailView");if(dv)dv.hidden=true;
  $("#listView").hidden=name!=="pets";
  const rv=viewEl("remindView");if(rv)rv.hidden=name!=="remind";
  const sv=viewEl("syncView");if(sv)sv.hidden=name!=="sync";
  const gv=viewEl("settingsView");if(gv)gv.hidden=name!=="settings";
  $("#navPets").classList.toggle("active",name==="pets");
  $("#navRemind").classList.toggle("active",name==="remind");
  $("#navSync").classList.toggle("active",name==="sync");
  $("#navSettings").classList.toggle("active",name==="settings");
  $("#newPetBtn").style.visibility=name==="pets"?"visible":"hidden";
  $("#pageTitle").textContent=TITLES[name][0];
  $("#pageSub").textContent=TITLES[name][1];
  if(name==="pets")loadPets();
  if(name==="remind"){loadReminders();renderNotify();}
  if(name==="sync"){renderSync();renderPreImport();}
  if(name==="settings")renderSettings();
  window.scrollTo(0,0);
}
window.__handleBack=function(){
  const emg=document.getElementById("emergencyOverlay");
  if(emg){emg.remove();return true;}
  const overlay=document.getElementById("photoOverlay");
  if(overlay){overlay.remove();return true;}
  if(!$("#modalMask").hidden){closeModal(null);return true;}
  const dv=viewEl("detailView");if(dv&&!dv.hidden){
    // 在档案的子功能页（照片/时间轴/健康等）按返回：先回该宠物档案，不跳主页
    if(currentDetailTab!=="basic"){switchTab("basic");window.scrollTo(0,0);return true;}
    confirmLeaveDetail().then(ok=>{if(ok)showTab("pets");});return true;}
  const rv=viewEl("remindView"),sv=viewEl("syncView"),gv=viewEl("settingsView");
  if((rv&&!rv.hidden)||(sv&&!sv.hidden)||(gv&&!gv.hidden)){showTab("pets");return true;}
  return false;
};
function ensureArrays(p){
  for(const k of RECORD_KEYS) if(!Array.isArray(p[k]))p[k]=[];
  return p;
}
const PET_FIELDS={name:"pf-name",species:"pf-species",breed:"pf-breed",sex:"pf-sex",neutered:"pf-neutered",birth_date:"pf-birth",weight_kg:"pf-weight",age_text:"pf-age",color:"pf-color",chip_no:"pf-chip",neuter_plan_date:"pf-neuter-plan",adopt_date:"pf-adopt",adopt_source:"pf-adopt-source",adopt_source_detail:"pf-adopt-detail",personality:"pf-personality",habits:"pf-habits",vet_name:"pf-vet",vet_phone:"pf-vet-phone",allergy:"pf-allergy",allergy_status:"pf-allergy-status",major_diseases:"pf-major",major_diseases_status:"pf-major-status",special_notes:"pf-special",note:"pf-note"};
const LOCKED_FIELDS=["name","species","breed","sex","birth_date"];
function profileLocked(p){return p.profile_locked!==false;}
function fillForm(p){
  ensureArrays(p);
  const locked=profileLocked(p);
  for(const [k,id] of Object.entries(PET_FIELDS)){const el=document.getElementById(id);if(el){const lock=locked&&LOCKED_FIELDS.includes(k);el.disabled=lock;el.readOnly=lock;el.classList.toggle("locked",lock);el.value=p[k]??"";}}
  const lh=$("#lockHint");if(lh)lh.textContent=locked
    ?"名字、种类、品种、性别、出生日期已锁定，不能修改；想改只能删除整个档案重新建。体重和绝育可随时改。"
    :"确认保存后，名字、种类、品种、性别、出生日期将锁定，不能再改；想改只能删除整个档案重新建。体重和绝育可随时改。";
  $("#detailTitle").innerHTML=`<h2>${esc(p.name)}</h2><p>${esc([p.species,p.breed,p.color,p.sex,ageText(p),p.weight_kg?p.weight_kg+" kg":"",p.neutered].filter(Boolean).join(" · "))}</p>`
    +(p.allergy?`<p class="allergy-line">⚠ 过敏/忌口：${esc(p.allergy)}${confirmBadge(p.allergy_status)}</p>`:"")
    +(p.special_notes?`<p class="allergy-line" style="color:#92580a">📌 特殊注意事项：${esc(p.special_notes)}</p>`:"")
    +(p.vet_phone?`<p class="vet-line">${esc(p.vet_name||"常用兽医")} <a href="tel:${esc(p.vet_phone.replace(/[^0-9+]/g,""))}">📞 ${esc(p.vet_phone)}</a></p>`:"");
  renderedPanels.clear();renderGuide();updatePhotoEntry();
  profileSnapshot=JSON.stringify(Object.values(PET_FIELDS).map(id=>document.getElementById(id)?.value??""));
}
function profileDirty(){
  if(!currentPet||!profileSnapshot)return false;
  return profileSnapshot!==JSON.stringify(Object.values(PET_FIELDS).map(id=>document.getElementById(id)?.value??""));
}
async function confirmLeaveDetail(){
  const dv=viewEl("detailView");
  if(!dv||dv.hidden||!profileDirty())return true;
  const ok=await showModal({title:"档案还没保存",text:"基本档案改了但还没点保存，离开就会丢掉这些修改。",okText:"不保存离开",danger:true});
  if(ok===true){profileSnapshot="";return true;}
  return false;
}
function renderGuide(){
  const g=$("#guideCard");if(!currentPet){g.hidden=true;return;}
  ensureArrays(currentPet);
  let text="",tab="";
  if(!profileLocked(currentPet)&&(!currentPet.species||!currentPet.sex)){text="先补全种类和性别，保存确认后基本信息将锁定。";tab="basic";}
  else if(!currentPet.vaccines.length){text="还没填疫苗。填上接种和下次日期，到期自动提醒。";tab="health";}
  else if(!currentPet.deworms.length){text="疫苗有了，再填驱虫下次日期就齐了。";tab="health";}
  g.hidden=!text;if(text){$("#guideText").textContent=text;$("#guideBtn").dataset.tab=tab;}
}
function openPet(id,tab,courseId){
  currentPet=findPet(id);if(!currentPet)return;
  if(courseId)openCourseId=Number(courseId);
  ensureView("detail");
  $("#listView").hidden=true;
  const rv=viewEl("remindView");if(rv)rv.hidden=true;
  const sv=viewEl("syncView");if(sv)sv.hidden=true;
  const gv=viewEl("settingsView");if(gv)gv.hidden=true;
  $("#detailView").hidden=false;$("#newPetBtn").style.visibility="hidden";
  $("#pageTitle").textContent="宠物档案";$("#pageSub").textContent=currentPet.name;
  photoShowLimit=12;if(tab==="photos"){photoFilter="";$$("#photoFilter button").forEach(x=>x.classList.toggle("active",!x.dataset.photoFilter));}fillForm(currentPet);switchTab(tab||"basic");window.scrollTo(0,0);
}
const TAB_GROUPS={basic:"archive",timeline:"archive",photos:"archive",illness:"health",health:"health",visits:"health",daily:"daily",cards:"cards"};
function switchTab(name){
  currentDetailTab=name;
  const group=TAB_GROUPS[name]||"archive";
  $$("[data-group-nav]").forEach(b=>b.classList.toggle("active",b.dataset.groupNav===group));
  $$("[data-tab]").forEach(b=>{b.classList.toggle("active",b.dataset.tab===name);b.hidden=b.dataset.group!==group;});
  const sub=viewEl("detailSubTabs");if(sub)sub.hidden=(group==="daily"||group==="cards");
  $$("[data-panel]").forEach(p=>p.hidden=p.dataset.panel!==name);
  $("#petForm").hidden=name!=="basic";
  // 时间轴是只读汇总，每次打开都重串，保证刚记的记录立刻出现
  if(currentPet&&name==="timeline")renderTimeline();
  // 页签第一次打开才渲染，打开档案不再连照片一起解码
  if(currentPet&&!renderedPanels.has(name)){
    renderedPanels.add(name);
    if(name==="illness")renderIllness();
    else if(name==="health"){renderHealth();renderMeds();fillCheckupForm();renderCustomReminders();}
    else if(name==="daily"){fillFoodForm();renderDaily();}
    else if(name==="visits"){renderVisits();renderSurgeries();renderWeights();}
    else if(name==="photos"){fillPhotoLinkOptions();renderPhotos();}
  }
}
function formObj(f){return Object.fromEntries(new FormData(f).entries());}
function syncProfileWeight(pet){
  const list=(pet.weights||[]).filter(r=>Number(r.weight_kg)>0)
    .slice().sort((a,b)=>String(a.date||"").localeCompare(String(b.date||"")));
  pet.weight_kg=list.length?String(list[list.length-1].weight_kg):"";
}
function recHtml(r,title,meta,delAttr){
  return `<div class="rec"><div class="rec-main"><h3>${esc(title)}</h3>
    <span class="meta">${esc(meta)}</span>${r.next_date?dueBadge(r.next_date):""}
    ${r.note?`<span class="meta">${esc(r.note)}</span>`:""}</div>
    <button type="button" class="danger" ${delAttr}="${r.id}">删除</button></div>`;
}
function bindDelete(attr,key,rerender,label){
  $$(`[${attr}]`).forEach(b=>b.addEventListener("click",async()=>{
    if(!await askConfirm(`删除这条${label}记录？`))return;
    const pet=currentPet;if(!pet)return;
    const idx=pet[key].findIndex(r=>r.id===Number(b.getAttribute(attr)));
    if(idx<0)return;
    const removed=pet[key][idx];
    pet[key]=pet[key].filter(r=>r.id!==removed.id);
    if(key==="weights"){syncProfileWeight(pet);fillForm(pet);}
    pet.updated_at=nowIso();saveDb();rerender();
    showUndo(`已删除${label}记录`,()=>{
      if(!pet[key].some(r=>r.id===removed.id))pet[key].splice(Math.min(idx,pet[key].length),0,removed);
      if(key==="weights")syncProfileWeight(pet);
      pet.updated_at=nowIso();saveDb();if(currentPet===pet){rerender();if(key==="weights")fillForm(pet);}
    });
  }));
}
// ===== 成长时间轴（1.3.20）：只读整合已有记录，不新增数据、不改结构 =====
let tlFilter="", tlShowLimit=60;
function tlAgeAt(pet,dateStr){
  if(!pet.birth_date||!dateStr)return "";
  const b=new Date(pet.birth_date+"T00:00:00"), d=new Date(dateStr+"T00:00:00");
  if(isNaN(b)||isNaN(d)||d<b)return "";
  let months=(d.getFullYear()-b.getFullYear())*12+(d.getMonth()-b.getMonth());
  if(d.getDate()<b.getDate())months--;
  if(months<1)return "出生不久";
  const y=Math.floor(months/12), m=months%12;
  return y?(m?`${y}岁${m}个月`:`${y}岁`):`${m}个月大`;
}
function collectTimeline(pet){
  ensureArrays(pet);
  const ev=[];
  const push=(date,icon,group,title,meta,tab,extra)=>ev.push(Object.assign({date:date||"",icon,group,title,meta:meta||"",tab},extra||{}));
  if(pet.birth_date)push(pet.birth_date,"🎂","daily",`${pet.name}出生`,[pet.species,pet.breed,pet.sex].filter(Boolean).join(" · "),"basic");
  if(pet.created_at)push(String(pet.created_at).slice(0,10),"🌱","daily","建档",`开始给${pet.name}记档案`,"basic");
  for(const r of pet.weights||[])push(r.date,"⚖️","daily",`体重 ${r.weight_kg} 公斤`,r.note,"visits");
  for(const a of pet.photos||[])push(String(a.created_at||"").slice(0,10),"📷","photo",`${a.category||"日常"}照片`,a.note,"photos",{thumb:a.data_url});
  for(const r of pet.vaccines||[])push(r.date,"💉","health",`疫苗：${r.name}`,[r.next_date?"下次 "+fmtDate(r.next_date):"",r.note].filter(Boolean).join(" · "),"health");
  for(const r of pet.deworms||[])push(r.date,"🪱","health",`驱虫：${r.name}${r.kind?"（"+r.kind+"）":""}`,[r.next_date?"下次 "+fmtDate(r.next_date):"",r.note].filter(Boolean).join(" · "),"health");
  for(const r of pet.meds||[])push(r.date,"💊","health",`喂药：${r.name}${r.dose?" · "+r.dose:""}`,[r.next_date?"下次 "+fmtDate(r.next_date):"",r.note].filter(Boolean).join(" · "),"health");
  for(const r of pet.visits||[])push(r.date,"🏥","health",`就诊${r.reason?"："+r.reason:""}`,[r.hospital,r.result,r.followup_advice?"复诊建议："+r.followup_advice:"",r.cost?"花费 "+r.cost+" 元":"",r.note].filter(Boolean).join(" · "),"visits");
  for(const r of pet.surgeries||[])push(r.date,"🩹","health",`手术：${r.name||""}`,[r.hospital,r.result,r.followup_advice?"复诊建议："+r.followup_advice:"",r.cost?"花费 "+r.cost+" 元":"",r.note].filter(Boolean).join(" · "),"visits");
  for(const r of pet.cares||[])push(r.date,r.kind==="洗澡"?"🛁":"✂️","daily",`护理：${r.kind}`,[r.next_date?"下次 "+fmtDate(r.next_date):"",r.note].filter(Boolean).join(" · "),"daily");
  for(const r of pet.breedings||[])push(r.date,"🌸","daily",r.kind,[r.due_date?"预产/关注 "+fmtDate(r.due_date):"",r.note].filter(Boolean).join(" · "),"daily");
  for(const c of pet.illnesses||[]){
    push(c.start_date,"🤒","health",`生病：${c.title}`,[c.status||"治疗中","花费累计 "+courseTotal(c)+" 元"].join(" · "),"illness",{courseId:c.id});
    for(const s of c.symptoms||[])push(s.date,"📝","health",`症状：${s.text}`,c.title,"illness",{courseId:c.id});
    for(const m of c.meds||[])push(m.start_date||c.start_date,"💊","health",`疗程用药：${m.name}${m.dose?" · "+m.dose:""}`,[c.title,`一天${m.times_per_day}次 · 吃${m.days}天`,m.cost?"药费 "+m.cost+" 元":""].filter(Boolean).join(" · "),"illness",{courseId:c.id});
    for(const v of c.visits||[])push(v.date,"🏥","health",`复诊：${c.title}`,[v.hospital,v.result,v.cost?"花费 "+v.cost+" 元":"",v.next_date?"下次复诊 "+fmtDate(v.next_date):""].filter(Boolean).join(" · "),"illness",{courseId:c.id});
  }
  // 日期倒序；没填日期的沉到最后
  ev.sort((a,b)=>(b.date||"").localeCompare(a.date||""));
  return ev;
}
function renderTimeline(){
  const box=$("#tlList");if(!box||!currentPet)return;
  const all=collectTimeline(currentPet);
  const counts={health:0,photo:0,daily:0};
  for(const e of all)if(counts[e.group]!==undefined)counts[e.group]++;
  $("#tlSummary").innerHTML=`<span>共 ${all.length} 条</span><span>💉 健康 ${counts.health}</span><span>📷 照片 ${counts.photo}</span><span>🐾 日常成长 ${counts.daily}</span>`;
  const list=tlFilter?all.filter(e=>e.group===tlFilter):all;
  if(!list.length){
    box.innerHTML=`<div class="empty"><div class="empty-paw">🌱</div><h2>这条线上还没有记录</h2><p class="hint">拍张照片、记一次体重、填疫苗日期，都会自动出现在这里，不用重复记。</p></div>`;
    return;
  }
  const shown=list.slice(0,tlShowLimit);
  let html="", lastMonth=null;
  for(const e of shown){
    const month=e.date?e.date.slice(0,7):"日期未填";
    if(month!==lastMonth){
      if(lastMonth!==null)html+="</div>";
      const label=month==="日期未填"?"日期未填":`${month.slice(0,4)}年${Number(month.slice(5,7))}月`;
      html+=`<h3 class="tl-month">${esc(label)}</h3><div class="tl-list">`;
      lastMonth=month;
    }
    const age=tlAgeAt(currentPet,e.date);
    const meta=[e.date?fmtDate(e.date):"日期未填",age,e.meta].filter(Boolean).join(" · ");
    html+=`<button type="button" class="tl-item" data-tl-tab="${esc(e.tab)}"${e.courseId?` data-tl-course="${e.courseId}"`:""}>
      <span class="tl-icon">${e.icon}</span>
      <span class="tl-main"><b>${esc(e.title)}</b><span>${esc(meta)}</span></span>
      ${e.thumb?`<img class="tl-thumb" src="${e.thumb}" alt="" loading="lazy" decoding="async">`:""}
    </button>`;
  }
  html+="</div>";
  if(list.length>shown.length)html+=`<button type="button" class="tl-more" id="tlMoreBtn">显示更多（还剩 ${list.length-shown.length} 条）</button>`;
  box.innerHTML=html;
  const more=$("#tlMoreBtn");
  if(more)more.addEventListener("click",()=>{tlShowLimit+=60;renderTimeline();});
  $$("[data-tl-tab]").forEach(b=>b.addEventListener("click",()=>{
    if(b.dataset.tlCourse)openCourseId=Number(b.dataset.tlCourse);
    if(b.dataset.tlTab==="photos")openPhotos(currentPet);
    else switchTab(b.dataset.tlTab);
    window.scrollTo(0,0);
  }));
}
function renderHealth(){
  const v=(currentPet?.vaccines||[]).slice().sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  $("#vaccineList").innerHTML=v.length?v.map(r=>recHtml(r,r.name,
    `接种：${fmtDate(r.date)}${r.next_date?" · 下次："+fmtDate(r.next_date):""}`,"data-del-vaccine")).join("")
    :`<p class="hint">暂无疫苗记录。</p>`;
  bindDelete("data-del-vaccine","vaccines",renderHealth,"疫苗");
  const d=(currentPet?.deworms||[]).slice().sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  $("#dewormList").innerHTML=d.length?d.map(r=>recHtml(r,`${r.name}${r.kind?"（"+r.kind+"）":""}`,
    `驱虫：${fmtDate(r.date)}${r.next_date?" · 下次："+fmtDate(r.next_date):""}`,"data-del-deworm")).join("")
    :`<p class="hint">暂无驱虫记录。</p>`;
  bindDelete("data-del-deworm","deworms",renderHealth,"驱虫");
}
// 用药状态（1.3.32）：status=正在服用/已停药/已完成；旧记录没标状态=未确认，不冒充当前用药
function medStatusOf(r){
  if(!r)return "未确认";
  if(r.status==="已停药"||r.status==="已完成")return r.status;
  if(r.stop_date&&r.stop_date<todayStr())return "已停药";
  if(r.status==="正在服用")return "正在服用";
  return "未确认";
}
function medIsCurrent(r){
  const start=r.start_date||r.date||"";
  if(start&&start>todayStr())return false; // 还没开始吃
  if(r.stop_date&&r.stop_date<todayStr())return false;
  return medStatusOf(r)==="正在服用";
}
// 用药确认追溯（1.3.35）：每次状态变更追加一条历史，含完整时间戳和确认人，永不覆盖旧历史
function medConfirmBy(pet){return String(pet?.owner_name||db.emergency?.name||"").trim()||"主人";}
function medAddHistory(r,action,pet){
  if(!Array.isArray(r.confirm_history))r.confirm_history=[];
  const at=nowIso(),by=medConfirmBy(pet);
  r.confirm_history.push({at,by,action,status:r.status||"",confirmed_status:r.confirmed_status||""});
  r.last_confirmed_at=at;r.last_confirmed_by=by;r.last_confirmed_date=at.slice(0,10);
  return r;
}
function medHistoryText(r){
  const h=Array.isArray(r.confirm_history)?r.confirm_history:[];
  if(!h.length)return r.last_confirmed_date?"最后确认 "+fmtDate(r.last_confirmed_date)+"（旧记录，无确认人历史）":"";
  const last=h[h.length-1];
  return `最后确认 ${fmt(last.at)} · ${last.by||"主人"} · ${last.action||""}（共 ${h.length} 次确认记录）`;
}
function medLabel(r){
  const bits=[r.name+(r.dose?" "+r.dose:"")];
  const st=medStatusOf(r);
  bits.push(st==="未确认"?"状态未确认（旧记录）":st);
  const start=r.start_date||r.date;
  if(start)bits.push(fmtDate(start)+" 开始");
  if(r.stop_date)bits.push(fmtDate(r.stop_date)+" 停药");
  const ht=medHistoryText(r);if(ht)bits.push(ht);
  if(confirmLabel(r.confirmed_status))bits.push(confirmLabel(r.confirmed_status));
  if(r.prescriber_hospital||r.prescriber_vet)bits.push("开药："+[r.prescriber_hospital,r.prescriber_vet].filter(Boolean).join(" · "));
  if(r.med_source)bits.push("来源："+r.med_source);
  if(r.note)bits.push(r.note);
  return bits.join(" · ");
}
function renderMeds(){
  const m=(currentPet?.meds||[]).slice().sort((a,b)=>String(b.start_date||b.date).localeCompare(String(a.start_date||a.date)));
  $("#medList").innerHTML=m.length?m.map(r=>{
    const st=medStatusOf(r);
    const acts=st==="正在服用"
      ?`<button type="button" data-confirm-med="${r.id}">确认还在吃</button><button type="button" data-stop-med="${r.id}">停药</button>`
      :st==="未确认"
      ?`<button type="button" data-confirm-med="${r.id}">还在吃</button><button type="button" data-stop-med="${r.id}">已停药</button>`:"";
    return `<div class="rec"><div class="rec-main"><b>${esc(r.name)}${r.dose?" · "+esc(r.dose):""}</b>
      <span class="meta">${esc(medLabel(r))}${r.next_date?" · 下次："+esc(fmtDate(r.next_date)):""}</span></div>
      <div class="rec-acts">${acts}<button type="button" class="danger" data-del-med="${r.id}">删除</button></div></div>`;
  }).join(""):`<p class="hint">暂无喂药记录。添加时选好状态，紧急医疗卡只把“正在服用”的标为当前用药。</p>`;
  bindDelete("data-del-med","meds",renderMeds,"喂药");
  $$("[data-stop-med]").forEach(b=>b.addEventListener("click",()=>{
    const r=(currentPet.meds||[]).find(x=>x.id===Number(b.dataset.stopMed));if(!r)return;
    r.status="已停药";r.stop_date=todayStr();medAddHistory(r,"确认停药",currentPet);
    currentPet.updated_at=nowIso();saveDb();remindersCache=null;renderMeds();
    toast("已标记停药，紧急医疗卡不再把它算当前用药");
  }));
  $$("[data-confirm-med]").forEach(b=>b.addEventListener("click",()=>{
    const r=(currentPet.meds||[]).find(x=>x.id===Number(b.dataset.confirmMed));if(!r)return;
    r.status="正在服用";r.stop_date="";medAddHistory(r,"确认还在吃",currentPet);
    if(!r.start_date&&r.date)r.start_date=r.date;
    currentPet.updated_at=nowIso();saveDb();remindersCache=null;renderMeds();
    toast("已确认还在吃，最后确认日期更新为今天（这是主人确认，不会改成兽医确认）");
  }));
}
function fillFoodForm(){
  const f=$("#foodForm");if(!f||!currentPet)return;
  for(const k of ["food_name","food_daily_g","food_stock_kg","food_stock_date"]){
    const el=f.elements.namedItem(k);if(el)el.value=currentPet[k]??"";
  }
  const autoEl=f.elements.namedItem("food_auto_deduct");if(autoEl)autoEl.checked=foodAuto(currentPet);
  const fr=foodState(currentPet);
  $("#foodHint").textContent=fr&&fr.daily
    ?fr.auto
      ?`当前约剩 ${fmtKg(fr.currentKg)} 公斤（从 ${fmtDate(fr.baseDate)} 的 ${fmtKg(fr.baseStock)} 公斤起，按每天 ${fr.daily} 克自动扣减），还能吃 ${fr.daysLeft} 天，大约 ${fmtDate(fr.date)} 吃完${fr.currentKg<=0?"，赶紧补粮":fr.daysLeft<=14?"，提醒页会催补粮":""}。`
      :`自动扣减已关，当前约剩 ${fmtKg(fr.currentKg)} 公斤，库存不随天数减少。按每天 ${fr.daily} 克估算还能吃 ${fr.daysLeft} 天，大约 ${fmtDate(fr.date)} 吃完。`
    :fr?`当前约剩 ${fmtKg(fr.currentKg)} 公斤。再填每天吃多少克，就能算还能吃几天。`
    :"填上每天吃多少克、基准时还剩多少公斤，这里会显示当前约剩多少。";
}
function renderDaily(){
  const c=(currentPet?.cares||[]).slice().sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  $("#careList").innerHTML=c.length?c.map(r=>recHtml(r,r.kind,
    `护理：${fmtDate(r.date)}${r.next_date?" · 下次："+fmtDate(r.next_date):""}`,"data-del-care")).join("")
    :`<p class="hint">暂无护理记录。</p>`;
  bindDelete("data-del-care","cares",renderDaily,"护理");
  const breeds=(currentPet?.breedings||[]).slice().sort((x,y)=>String(y.date).localeCompare(String(x.date)));
  $("#breedList").innerHTML=breeds.length?breeds.map(r=>recHtml(r,r.kind,
    `${fmtDate(r.date)}${r.due_date?" · 预产/关注："+fmtDate(r.due_date):""}`,"data-del-breed")).join("")
    :`<p class="hint">暂无发情/繁殖记录。</p>`;
  bindDelete("data-del-breed","breedings",renderDaily,"繁殖");
}
function linkedPhotoText(pet,type,id){
  const list=(pet.photos||[]).filter(a=>photoLinkValue(a)===type+":"+id);
  return list.length?`📎 关联照片 ${list.length} 张（${[...new Set(list.map(a=>a.category||"日常"))].join("、")}），在照片页看`:"";
}
function renderVisits(){
  const v=(currentPet?.visits||[]).slice().sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  $("#visitList").innerHTML=v.length?v.map(r=>recHtml(r,
    `${fmtDate(r.date)}${r.hospital?" · "+r.hospital:""}${r.reason?" · "+r.reason:""}`,
    [r.result,r.followup_advice?"复诊建议："+r.followup_advice:"",linkedPhotoText(currentPet,"visit",r.id),r.cost?"花费 "+r.cost+" 元":""].filter(Boolean).join(" · ")||"无详情","data-del-visit")).join("")
    :`<p class="hint">暂无就诊记录。</p>`;
  bindDelete("data-del-visit","visits",renderVisits,"就诊");
}
function renderSurgeries(){
  const box=viewEl("surgeryList");if(!box||!currentPet)return;
  ensureArrays(currentPet);
  const v=currentPet.surgeries.slice().sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  box.innerHTML=v.length?v.map(r=>recHtml(r,
    `${fmtDate(r.date)} · ${r.name||"手术"}${r.hospital?" · "+r.hospital:""}`,
    [r.result,r.followup_advice?"复诊建议："+r.followup_advice:"",linkedPhotoText(currentPet,"surgery",r.id),r.cost?"花费 "+r.cost+" 元":""].filter(Boolean).join(" · ")||"无详情","data-del-surgery")).join("")
    :`<p class="hint">暂无手术记录。做过手术就记一条，紧急卡会带上。</p>`;
  bindDelete("data-del-surgery","surgeries",renderSurgeries,"手术");
}
function renderWeights(){
  const w=(currentPet?.weights||[]).slice().sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  if(w.length<2){$("#weightChart").innerHTML=w.length?`<p class="hint">再记一次体重就能看趋势。</p>`:"";}
  else{
    const W=720,H=200,pad=36,vals=w.map(r=>Number(r.weight_kg));
    let min=Math.min(...vals),max=Math.max(...vals);if(min===max){min-=0.5;max+=0.5;}
    const coords=w.map((r,i)=>[pad+i*(W-pad*2)/(w.length-1),H-pad-(Number(r.weight_kg)-min)*(H-pad*2)/(max-min),r]);
    $("#weightChart").innerHTML=`<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="体重趋势图">
      <line x1="${pad}" y1="${H-pad}" x2="${W-pad}" y2="${H-pad}" stroke="#9db3aa"/>
      <polyline fill="none" stroke="#07a05a" stroke-width="3" points="${coords.map(([x,y])=>x+","+y).join(" ")}"/>
      ${coords.map(([x,y,r])=>`<circle cx="${x}" cy="${y}" r="5" fill="#07a05a"><title>${esc(fmtDate(r.date))}：${esc(r.weight_kg)} kg</title></circle>`).join("")}
      <text x="${pad}" y="22" fill="currentColor">体重 kg，最高 ${max}</text>
      <text x="${pad}" y="${H-8}" fill="currentColor">最低 ${min}</text></svg>`;
  }
  const desc=w.slice().reverse();
  const lastW=desc[0];const sinceW=lastW?daysSince(lastW.date):null;
  $("#weightList").innerHTML=(desc.length&&sinceW!==null&&sinceW>=0?`<p class="hint">最近一次称重 ${fmtDate(lastW.date)}，距今 ${sinceW} 天${sinceW>=30?"，该再称一次了":""}。</p>`:"")+(desc.length?desc.map(r=>recHtml(r,`${r.weight_kg} kg`,fmtDate(r.date),"data-del-weight")).join("")
    :`<p class="hint">暂无体重记录。</p>`);
  bindDelete("data-del-weight","weights",renderWeights,"体重");
}
let photoShowLimit=12;
const renderedPanels=new Set();
function updatePhotoEntry(){
  const b=viewEl("photosTabBtn");if(!b||!currentPet)return;
  const n=(currentPet.photos||[]).length;
  b.textContent=n?`📷 照片 ${n}张`:"📷 照片";
}
function openPhotos(pet){
  photoFilter="";
  $$("#photoFilter button").forEach(x=>x.classList.toggle("active",!x.dataset.photoFilter));
  if(pet&&(!currentPet||currentPet.id!==pet.id||viewEl("detailView")?.hidden)){openPet(pet.id,"photos");}
  else{switchTab("photos");renderPhotos();}
  updatePhotoEntry();
  setTimeout(()=>viewEl("photoList")?.scrollIntoView({block:"start"}),60);
}
function photoLinkOptionsHtml(pet,selected){
  ensureArrays(pet);
  const visits=pet.visits.slice().sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  const courses=pet.illnesses.slice().sort((a,b)=>String(b.start_date).localeCompare(String(a.start_date)));
  const surgeries=pet.surgeries.slice().sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  const opt=(v,label)=>`<option value="${v}"${v===selected?" selected":""}>${esc(label)}</option>`;
  return opt("","不关联")
    +visits.map(r=>opt("visit:"+r.id,`就诊 ${fmtDate(r.date)}${r.reason?" · "+r.reason:""}`)).join("")
    +courses.map(c=>opt("illness:"+c.id,`疗程 ${c.title}（${c.status||"治疗中"}）`)).join("")
    +surgeries.map(r=>opt("surgery:"+r.id,`手术 ${fmtDate(r.date)} · ${r.name||""}`)).join("");
}
function fillPhotoLinkOptions(){
  const sel=viewEl("photoForm")?.elements?.namedItem("link_target");
  if(sel&&currentPet)sel.innerHTML=photoLinkOptionsHtml(currentPet,sel.value||"");
}
function renderPhotos(){
  updatePhotoEntry();
  fillPhotoLinkOptions(); // 就诊/疗程/手术刚新增时，顶部关联下拉也要跟上
  const all=currentPet?.photos||[];
  const filtered=(photoFilter?all.filter(a=>(a.category||"日常")===photoFilter):all).slice().reverse();
  const list=filtered.slice(0,photoShowLimit);
  $("#photoList").innerHTML=(list.length?list.map(a=>`<article class="attachment">
    <img src="${a.data_url}" alt="${esc(a.filename)}" loading="lazy" decoding="async" data-view-photo="${a.id}">
    <div class="attachment-body"><span class="badge">${esc(a.category||"日常")}</span><span class="name">${esc(a.filename)}</span>
    <span class="hint">${esc(fmt(a.created_at))} · ${(a.size/1024).toFixed(1)} KB</span>
    ${a.note?`<span>${esc(a.note)}</span>`:""}
    ${photoLink(currentPet,a)?`<span class="photo-link-line">📎 ${esc(photoLink(currentPet,a).label)}</span>`:""}
    <label style="margin:0;font-size:13px">关联到<select data-photo-link="${a.id}">${photoLinkOptionsHtml(currentPet,photoLinkValue(a))}</select></label>
    <button type="button" class="danger" data-del-photo="${a.id}">删除照片</button></div></article>`).join("")
    :`<p class="hint">${photoFilter?"这个分类下暂无照片。":"暂无照片。"}</p>`)
    +(filtered.length>list.length?`<button type="button" id="photoMoreBtn">显示更多照片（还剩 ${filtered.length-list.length} 张）</button>`:"");
  const moreBtn=$("#photoMoreBtn");
  if(moreBtn)moreBtn.addEventListener("click",()=>{photoShowLimit+=12;renderPhotos();});
  bindDelete("data-del-photo","photos",renderPhotos,"照片");
  $$("[data-photo-link]").forEach(sel=>sel.addEventListener("change",()=>{
    const a=(currentPet?.photos||[]).find(x=>x.id===Number(sel.dataset.photoLink));if(!a)return;
    const link=parsePhotoLink(sel.value);
    a.link_type=link.link_type;a.link_id=link.link_id;
    a.illness_id=link.link_type==="illness"?link.link_id:"";
    currentPet.updated_at=nowIso();saveDb();renderPhotos();
    toast(link.link_type?"已关联，"+photoLink(currentPet,a).label:"已取消关联");
  }));
  $$("[data-view-photo]").forEach(img=>img.addEventListener("click",()=>{
    const a=list.find(x=>x.id===Number(img.dataset.viewPhoto));if(!a)return;
    const o=document.createElement("div");o.id="photoOverlay";
    o.style.cssText="position:fixed;inset:0;background:rgba(0,0,0,.92);z-index:50;display:grid;place-items:center;padding:12px";
    o.innerHTML=`<img src="${a.data_url}" style="max-width:100%;max-height:100%;object-fit:contain" alt="${esc(a.filename)}">`;
    o.addEventListener("click",()=>o.remove());document.body.appendChild(o);
  }));
}

// 应用内弹窗，不用系统弹窗，避免露出网址
let modalResolve=null;
function showModal({title,text="",input=false,placeholder="",okText="确定",cancelText="取消",danger=false,inputType="text",label="宠物名",allowEmpty=false}){
  $("#modalTitle").textContent=title;
  $("#modalText").textContent=text;$("#modalText").hidden=!text;
  const inp=$("#modalInput");inp.value="";inp.placeholder=placeholder;inp.type=inputType;
  inp.inputMode=inputType==="number"?"decimal":"";inp.step=inputType==="number"?"0.01":"";inp.min=inputType==="number"?"0":"";
  $("#modalInputWrap").firstChild.textContent=label;
  inp.dataset.allowEmpty=allowEmpty?"1":"";
  $("#modalInputWrap").hidden=!input;
  $("#modalChoices").hidden=true;$("#modalChoices").innerHTML="";
  const ok=$("#modalOk");ok.hidden=false;ok.textContent=okText;
  $("#modalCancel").textContent=cancelText;
  ok.className=danger?"danger":"primary";
  $("#modalMask").hidden=false;
  if(input)setTimeout(()=>{inp.focus();inp.scrollIntoView({block:"center"});},80);
  return new Promise(res=>{modalResolve=res;});
}
function closeModal(value){
  $("#modalMask").hidden=true;
  if(modalResolve){modalResolve(value);modalResolve=null;}
}
// 列表选择弹窗（主页拍照选宠物用）：点一项返回它的值，取消/返回键返回 null
function showChoiceModal({title,text="",choices}){
  $("#modalTitle").textContent=title;
  $("#modalText").textContent=text;$("#modalText").hidden=!text;
  $("#modalInputWrap").hidden=true;
  $("#modalOk").hidden=true;
  const box=$("#modalChoices");
  box.innerHTML=choices.map((c,i)=>`<button type="button" data-choice="${i}">${esc(c.label)}</button>`).join("");
  box.hidden=false;
  $$("#modalChoices [data-choice]").forEach(b=>b.addEventListener("click",()=>closeModal(choices[Number(b.dataset.choice)].value)));
  $("#modalMask").hidden=false;
  return new Promise(res=>{modalResolve=res;});
}
$("#undoBtn").addEventListener("click",()=>{
  const restore=undoRestore;hideUndo();
  if(restore){restore();toast("已恢复");}
});
$("#saveRetryBtn").addEventListener("click",()=>{savePending=true;flushSave();});
$("#modalCancel").addEventListener("click",()=>closeModal(null));
$("#modalOk").addEventListener("click",()=>{
  const inp=$("#modalInput");
  if(!$("#modalInputWrap").hidden){
    if(!inp.value.trim()&&!inp.dataset.allowEmpty){toast("先填内容");inp.focus();return;}
    closeModal(inp.value);
  }else closeModal(true);
});
$("#modalMask").addEventListener("click",e=>{if(e.target.id==="modalMask")closeModal(null);});
$("#modalInput").addEventListener("keydown",e=>{if(e.key==="Enter")$("#modalOk").click();});
async function askConfirm(title,text=""){
  return (await showModal({title,text,okText:"删除",danger:true}))===true;
}
$("#petList").addEventListener("click",e=>{
  const b=e.target.closest("[data-pet-id]");if(b)openPet(Number(b.dataset.petId),"basic");
});
$("#petEntryRow").addEventListener("click",e=>{
  const b=e.target.closest("[data-pet-entry]");if(b)openPet(Number(b.dataset.petEntry),"basic");
});
$("#homeToday").addEventListener("click",e=>{
  const b=e.target.closest("[data-home-pet]");if(b)openPet(Number(b.dataset.homePet),b.dataset.homeTab,b.dataset.homeCourse);
});
$("#quickRow").addEventListener("click",e=>{
  const b=e.target.closest("[data-quick]");if(!b)return;
  const k=b.dataset.quick;
  if(k==="add")addPetFlow();
  else if(k==="remind")showTab("remind");
  else if(k==="sync")showTab("sync");
});
function bindRemind(){
  $("#remindList").addEventListener("click",e=>{
    const b=e.target.closest("[data-remind-pet]");if(b)openPet(Number(b.dataset.remindPet),b.dataset.remindTab,b.dataset.remindCourse);
  });
  const chips=viewEl("remindPetFilter");
  if(chips)chips.addEventListener("click",e=>{
    const b=e.target.closest("[data-remind-filter]");if(!b)return;
    remindPetFilter=b.dataset.remindFilter;loadReminders();
  });
}
$$("#petFilter button").forEach(b=>b.addEventListener("click",()=>{
  petFilter=b.dataset.filter;
  $$("#petFilter button").forEach(x=>x.classList.toggle("active",x===b));loadPets();
}));
$("#searchInput").addEventListener("input",()=>{clearTimeout(searchTimer);searchTimer=setTimeout(loadPets,200);});
function newPet(data){
  const p=Object.assign({id:uid(),name:"",species:"猫",breed:"",sex:"",neutered:"",birth_date:"",age_text:"",
    weight_kg:"",color:"",chip_no:"",neuter_plan_date:"",vet_name:"",vet_phone:"",allergy:"",allergy_status:"",major_diseases:"",major_diseases_status:"",special_notes:"",note:"",
    food_name:"",food_daily_g:"",food_stock_kg:"",food_stock_date:"",food_auto_deduct:true,profile_locked:false,
    vaccines:[],deworms:[],meds:[],visits:[],surgeries:[],weights:[],photos:[],cares:[],breedings:[],illnesses:[],custom_reminders:[],daily_logs:[],supplies:[],purchases:[],adopt_date:"",checkup_last_date:"",checkup_next_date:"",checkup_interval_days:"",
    created_at:nowIso(),updated_at:nowIso()},data||{});
  db.pets.push(p);saveDb();return p;
}
function finishNewPet(name,photo){
  const dup=db.pets.some(p=>String(p.name||"").trim()===name);
  const pet=newPet({name,photos:photo?[photo]:[]});
  openPet(pet.id);
  toast((dup?"已有同名档案，别建混了。":"")+(photo?"照片已存进档案作封面。":"")+"补全基本信息，保存确认后将锁定",4200);
}
// 添加宠物附照片（可选）：拍照/相册/不加都能建档；选完或跳过才真正建档，中途取消不留只有名字的残档
async function addPetPhotoChoice(name){
  while(true){
    const how=await showChoiceModal({title:`给“${name}”附一张照片？`,text:"可选，不加也能建档。照片带水印存进档案。",
      choices:[{label:"📷 拍照",value:"camera"},{label:"🖼 从相册选",value:"gallery"},{label:"不加照片，直接建档",value:"skip"}]});
    if(how===null||how===undefined)return; // 取消=放弃添加，不建档
    if(how==="skip"){finishNewPet(name,null);return;}
    if(how==="camera"){
      pendingNewPetName=name;
      const started=await startInAppPhoto({name});
      if(started)return; // 拍完在 __onPhotoTaken 里建档；取消在 __onPhotoError 里回到这里
      pendingNewPetName=null;continue;
    }
    // 相册选：选完先预览，确认才建档；没选回到选择
    const file=await new Promise(res=>{
      const inp=document.createElement("input");inp.type="file";inp.accept="image/*";inp.style.display="none";
      document.body.appendChild(inp);
      inp.addEventListener("change",()=>{const f=inp.files[0]||null;inp.remove();res(f);});
      inp.addEventListener("cancel",()=>{inp.remove();res(null);});
      inp.click();
    });
    if(!file)continue;
    if(file.size>10*1024*1024){toast("照片不能超过 10MB");continue;}
    if(!file.type.startsWith("image/")){toast("只能选图片文件");continue;}
    try{
      const shrunk=await shrinkImage(file,{name});
      const use=await previewNewPetPhoto(name,shrunk.data_url);
      if(use==="use"){
        finishNewPet(name,{id:uid(),filename:file.name,content_type:"image/jpeg",category:"日常",
          link_type:"",link_id:"",illness_id:"",note:"建档照片 · 水印",created_at:nowIso(),size:shrunk.size,data_url:shrunk.data_url});
        return;
      }
      if(use==="skip"){finishNewPet(name,null);return;}
      // 重选：回到选择
    }catch(e){toast(e.message||"照片读取失败，再试一次");}
  }
}
function previewNewPetPhoto(name,dataUrl){
  return new Promise(res=>{
    const o=document.createElement("div");
    o.style.cssText="position:fixed;inset:0;background:rgba(0,0,0,.92);z-index:60;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:16px";
    o.innerHTML=`<div style="color:#fff;font-size:17px">这张作“${esc(name)}”的封面？</div>
      <img src="${dataUrl}" style="max-width:100%;max-height:62vh;object-fit:contain;border-radius:14px" alt="">
      <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center">
      <button type="button" data-v="use" class="primary" style="padding:12px 22px">用这张，建档</button>
      <button type="button" data-v="retry" style="padding:12px 18px">重选</button>
      <button type="button" data-v="skip" style="padding:12px 18px">不用照片建档</button></div>`;
    o.addEventListener("click",e=>{const b=e.target.closest("[data-v]");if(b){o.remove();res(b.dataset.v);}});
    document.body.appendChild(o);
  });
}
async function addPetFlow(){
  const name=await showModal({title:"添加宠物",input:true,placeholder:"宠物名",okText:"下一步"});
  if(!name||!name.trim())return;
  addPetPhotoChoice(name.trim());
}
$("#homePhotoBtn").addEventListener("click",homePhotoFlow);bindAlbumSwitch("saveAlbumHome");
$("#newPetBtn").addEventListener("click",addPetFlow);
$("#emptyAddBtn").addEventListener("click",addPetFlow);
function bindDetail(){
  $("#guideBtn").addEventListener("click",e=>switchTab(e.currentTarget.dataset.tab||"basic"));
  $$("[data-group-nav]").forEach(b=>b.addEventListener("click",()=>{
    const first={archive:"basic",health:"health",daily:"daily",cards:"cards"}[b.dataset.groupNav]||"basic";
    switchTab(first);window.scrollTo(0,0);
  }));
  $("#medicalExportBtn").addEventListener("click",exportMedical);
  const emgBtn=viewEl("emergencyViewBtn");if(emgBtn)emgBtn.addEventListener("click",()=>{if(currentPet&&window.__openEmergencyCard)window.__openEmergencyCard(currentPet);});
  $("#checkupForm").addEventListener("submit",e=>{
    e.preventDefault();if(!currentPet)return;
    const data=formObj(e.currentTarget);
    const interval=Number(data.checkup_interval_days)>0?Number(data.checkup_interval_days):365;
    currentPet.checkup_last_date=data.checkup_last_date||"";
    currentPet.checkup_interval_days=String(interval);
    currentPet.checkup_next_date=data.checkup_next_date
      ||(data.checkup_last_date?addDays(data.checkup_last_date,interval):"");
    currentPet.updated_at=nowIso();saveDb();fillCheckupForm();
    toast(currentPet.checkup_next_date?`体检提醒已设，下次 ${fmtDate(currentPet.checkup_next_date)}`:"已保存，填下次体检日期才会提醒");
  });
  $("#customForm").addEventListener("submit",e=>{
    e.preventDefault();if(!currentPet)return;
    const data=formObj(e.currentTarget);
    if(!data.title.trim()||!data.date){toast("事项和日期都要填");return;}
    ensureArrays(currentPet).custom_reminders.push({id:uid(),title:data.title.trim(),date:data.date,
      interval_days:Number(data.interval_days)>0?String(Number(data.interval_days)):"",note:data.note||""});
    currentPet.updated_at=nowIso();saveDb();e.currentTarget.reset();renderCustomReminders();
    toast("自定义提醒已添加，到期进提醒页");
  });
  $$("#tlFilter button").forEach(b=>b.addEventListener("click",()=>{
    tlFilter=b.dataset.tlFilter;tlShowLimit=60;
    $$("#tlFilter button").forEach(x=>x.classList.toggle("active",x===b));renderTimeline();
  }));
$("#backBtn").addEventListener("click",async()=>{
  if(currentDetailTab!=="basic"){switchTab("basic");window.scrollTo(0,0);return;}
  if(await confirmLeaveDetail())showTab("pets");});
$$("[data-tab]").forEach(b=>b.addEventListener("click",()=>switchTab(b.dataset.tab)));
$("#petForm").addEventListener("submit",async e=>{
  e.preventDefault();if(!currentPet)return;
  const wasLocked=profileLocked(currentPet);
  const nameEl=document.getElementById("pf-name");
  if(!wasLocked&&!nameEl.value.trim()){toast("名字不能为空");nameEl.focus();return;}
  const weightVal=document.getElementById("pf-weight").value;
  if(weightVal!==""&&(!(Number(weightVal)>0)||Number(weightVal)>300)){toast("体重填大于 0、最多 300 的公斤数");return;}
  const birthVal=document.getElementById("pf-birth").value;
  if(!wasLocked&&birthVal&&birthVal>todayStr()){toast("出生日期不能晚于今天");return;}
  if(!wasLocked){
    const lockVals=[["名字","pf-name"],["种类","pf-species"],["品种","pf-breed"],["性别","pf-sex"],["出生日期","pf-birth"]]
      .map(([label,id])=>{const v=document.getElementById(id).value.trim();return `${label}：${v||"未填（保存后将锁定为空，不能再补）"}`;}).join("\n");
    const ok=await showModal({title:"确认保存档案？",text:lockVals+"\n\n保存后上面五项就不能再改了；只有体重和绝育可以随时改。想改这些，只能删除整个档案重新建。请核对无误再确认。",okText:"确认保存"});
    if(ok!==true)return;
  }
  const data={};for(const [k,id] of Object.entries(PET_FIELDS)){const el=document.getElementById(id);if(el)data[k]=(wasLocked&&LOCKED_FIELDS.includes(k))?currentPet[k]:el.value;}
  Object.assign(currentPet,data);currentPet.profile_locked=true;currentPet.updated_at=nowIso();saveDb();
  // 立刻落盘；保存完留在该宠物档案，不跳主页（队长要求）
  if(!flushSave()){fillForm(currentPet);return;}
  const savedName=currentPet.name;
  fillForm(currentPet);renderGuide();
  $("#saveHint").textContent="已保存到这台手机 "+new Date().toLocaleTimeString("zh-CN",{hour12:false});
  toast(`✓ “${savedName}”档案已保存`,3200);
});
$("#deletePetBtn").addEventListener("click",async()=>{
  if(!currentPet||!await askConfirm(`删除“${currentPet.name}”的档案？`,"疫苗、喂药、就诊、照片都会一起删除。删除后 8 秒内可撤销。"))return;
  const pet=currentPet, idx=db.pets.findIndex(p=>p.id===pet.id);
  db.pets=db.pets.filter(p=>p.id!==pet.id);saveDb();showTab("pets");
  showUndo(`已删除“${pet.name}”的档案`,()=>{
    if(!db.pets.some(p=>p.id===pet.id))db.pets.splice(Math.min(Math.max(idx,0),db.pets.length),0,pet);
    saveDb();loadPets();
  });
});
function addRecord(formId,key,rerender,label){
  $(formId).addEventListener("submit",e=>{
    e.preventDefault();if(!currentPet)return;
    const rec=Object.assign({id:uid()},formObj(e.currentTarget));
    if(rec.weight_kg!==undefined&&rec.weight_kg!==""&&(!(Number(rec.weight_kg)>0)||Number(rec.weight_kg)>300)){toast("体重填 0 到 300 之间的公斤数");return;}
    if(rec.cost!==undefined&&rec.cost!==""&&!(Number(rec.cost)>=0)){toast("花费不能是负数");return;}
    if("date" in rec&&!rec.date)rec.date=todayStr();
    if(key==="meds"){
      if(!rec.start_date)rec.start_date=todayStr();
      rec.date=rec.start_date;
      if(rec.stop_date&&rec.stop_date<rec.start_date){toast("停药日期不能早于开始用药日期");return;}
      if((rec.status==="已停药"||rec.status==="已完成")&&!rec.stop_date)rec.stop_date=todayStr();
      if(rec.status==="正在服用")rec.stop_date="";
      medAddHistory(rec,"新建用药记录",currentPet);
    }
    if(rec.next_date&&rec.date&&rec.next_date<rec.date){toast("下次日期不能早于这次日期");return;}
    // 周期自动推算：填了周期没填下次日期，按这次日期加周期
    if(Number(rec.cycle_days)>0&&rec.date&&!rec.next_date)rec.next_date=addDays(rec.date,Number(rec.cycle_days));
    ensureArrays(currentPet)[key].push(rec);
    if(key==="weights")syncProfileWeight(currentPet);
    currentPet.updated_at=nowIso();saveDb();e.currentTarget.reset();rerender();
    if(key==="weights")fillForm(currentPet);
    toast(label+"已添加");
  });
}
addRecord("#vaccineForm","vaccines",renderHealth,"疫苗记录");
addRecord("#dewormForm","deworms",renderHealth,"驱虫记录");
addRecord("#medForm","meds",renderMeds,"喂药记录");
addRecord("#visitForm","visits",()=>{renderVisits();fillPhotoLinkOptions();},"就诊记录");
addRecord("#surgeryForm","surgeries",()=>{renderSurgeries();fillPhotoLinkOptions();},"手术记录");
addRecord("#weightForm","weights",renderWeights,"体重记录");
addRecord("#careForm","cares",renderDaily,"护理记录");
addRecord("#breedForm","breedings",renderDaily,"繁殖记录");
$("#foodForm").addEventListener("submit",e=>{
  e.preventDefault();if(!currentPet)return;
  const data=formObj(e.currentTarget);
  if(data.food_daily_g!==""&&!(Number(data.food_daily_g)>=0)){toast("每天克数不能是负数");return;}
  if(data.food_stock_kg!==""&&!(Number(data.food_stock_kg)>=0)){toast("剩余公斤数不能是负数");return;}
  if(data.food_stock_date&&data.food_stock_date>todayStr()){toast("基准日期不能晚于今天");return;}
  const oldState=foodState(currentPet);
  const stockChanged=String(data.food_stock_kg??"")!==String(currentPet.food_stock_kg??"")
    ||String(data.food_stock_date||todayStr())!==String(currentPet.food_stock_date||todayStr());
  const dailyChanged=String(data.food_daily_g??"")!==String(currentPet.food_daily_g??"");
  const wasAuto=foodAuto(currentPet);
  const auto=e.currentTarget.elements.namedItem("food_auto_deduct")?.checked!==false;
  currentPet.food_name=data.food_name;currentPet.food_daily_g=data.food_daily_g;
  currentPet.food_auto_deduct=auto;
  if(stockChanged){
    currentPet.food_stock_kg=data.food_stock_kg;
    currentPet.food_stock_date=data.food_stock_date||todayStr();
  }else if(oldState&&(wasAuto!==auto||(dailyChanged&&wasAuto))){
    // 开关切换或改每天克数时，先按旧状态结清到今天：关则冻结当前剩余，开则从今天起扣，不倒扣关着的日子。
    currentPet.food_stock_kg=String(oldState.currentKg);
    currentPet.food_stock_date=todayStr();
  }
  currentPet.updated_at=nowIso();saveDb();fillFoodForm();
  toast(auto?"喂食信息已保存，库存会按天自动扣减":"喂食信息已保存，自动扣减已关");
});
$("#foodRefillBtn").addEventListener("click",async()=>{
  if(!currentPet)return;
  const current=foodState(currentPet)?.currentKg||0;
  const kg=await showModal({title:"补粮叠加",text:`当前约剩 ${fmtKg(current)} 公斤。填这次新买了多少公斤，会叠加到当前剩余上。`,input:true,inputType:"number",label:"新补粮（kg）",placeholder:"如 5",okText:"叠加保存"});
  if(kg===null)return;
  if(!addFoodStock(currentPet,kg)){toast("补粮公斤数要大于 0");return;}
  currentPet.updated_at=nowIso();saveDb();fillFoodForm();
  toast(`已叠加，当前约剩 ${fmtKg(foodState(currentPet).currentKg)} 公斤`);
});
function readFile(file){return new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(r.result);r.onerror=()=>rej(new Error("读取文件失败"));r.readAsDataURL(file);});}
async function shrinkImage(file,pet){
  const url=await readFile(file);
  const wm=await addWatermark(url,"",pet);
  return{data_url:wm.data_url,size:wm.size,watermarked:true};
}
$("#photoForm").addEventListener("submit",e=>e.preventDefault());
$("#photoForm").elements.namedItem("file").addEventListener("change",async e=>{
  if(!currentPet)return;const form=$("#photoForm");
  const file=e.target.files[0];if(!file)return;
  if(file.size>10*1024*1024){toast("照片不能超过 10MB");return;}
  if(!file.type.startsWith("image/")){toast("只能选图片文件");return;}
  try{
    const shrunk=await shrinkImage(file);
    const link=parsePhotoLink(form.elements.namedItem("link_target")?.value||"");
    ensureArrays(currentPet).photos.push({id:uid(),filename:file.name,content_type:shrunk.watermarked?"image/jpeg":(file.type||"image/jpeg"),
      category:form.elements.namedItem("category")?.value||"日常",
      link_type:link.link_type,link_id:link.link_id,illness_id:link.link_type==="illness"?link.link_id:"",
      note:form.elements.namedItem("note").value,created_at:nowIso(),size:shrunk.size,data_url:shrunk.data_url});
    currentPet.updated_at=nowIso();saveDb();form.reset();renderPhotos();toast("照片已加水印并保存，点这里查看",5000,()=>openPhotos(currentPet));
  }catch(err){toast(err.message||"照片保存失败");}
});

}

// ===== 1.3.21：体检 / 自定义提醒 / 医疗档案导出 =====
function fillCheckupForm(){
  const f=viewEl("checkupForm");if(!f||!currentPet)return;
  f.elements.namedItem("checkup_last_date").value=currentPet.checkup_last_date||"";
  f.elements.namedItem("checkup_next_date").value=currentPet.checkup_next_date||"";
  f.elements.namedItem("checkup_interval_days").value=currentPet.checkup_interval_days||"365";
  const hint=viewEl("checkupHint");
  if(hint)hint.textContent=currentPet.checkup_next_date
    ?`下次体检 ${fmtDate(currentPet.checkup_next_date)}，到期进提醒页；在提醒页点完成会自动按周期排下一次。`
    :"填下次体检日期就开始提醒；只填上次体检和周期，会自动推算下次。";
}
function renderCustomReminders(){
  const box=viewEl("customList");if(!box||!currentPet)return;
  ensureArrays(currentPet);
  const list=currentPet.custom_reminders.slice().sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  box.innerHTML=list.length?list.map(r=>recHtml({id:r.id,next_date:r.date,note:r.note},
    r.title,`${fmtDate(r.date)}${Number(r.interval_days)>0?" · 每"+r.interval_days+"天重复":" · 只提醒一次"}`,
    "data-del-custom")).join("")
    :`<p class="hint">暂无自定义提醒。如“下周带它称重”“换猫砂”。</p>`;
  bindDelete("data-del-custom","custom_reminders",renderCustomReminders,"自定义提醒");
}
function medicalHtml(pet,includeContact){
  ensureArrays(pet);
  const e=db.emergency||{};
  const rows=(items,fn)=>items.length?items.map(fn).join(""):`<tr><td colspan="4" class="none">暂无记录</td></tr>`;
  const byDate=(a,b)=>String(b.date||b.start_date||"").localeCompare(String(a.date||a.start_date||""));
  const weights=(pet.weights||[]).slice().sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  const latestW=weights.length?weights[weights.length-1]:null;
  const totalCost=(pet.visits||[]).reduce((s,r)=>s+(Number(r.cost)||0),0)
    +(pet.surgeries||[]).reduce((s,r)=>s+(Number(r.cost)||0),0)
    +(pet.illnesses||[]).reduce((s,c)=>s+courseTotal(c),0);
  const reportPhotos=(pet.photos||[]).filter(isReportPhoto)
    .slice().sort((a,b)=>String(b.created_at||"").localeCompare(String(a.created_at||"")));
  const basic=[["名字",pet.name],["种类 / 品种",[pet.species,pet.breed].filter(Boolean).join(" · ")],
    ["性别",pet.sex],["出生日期",pet.birth_date?fmtDate(pet.birth_date):(pet.age_text||"")],
    ["年龄",ageText(pet)],["绝育",pet.neutered],
    ["体重",latestW?latestW.weight_kg+" kg（"+fmtDate(latestW.date)+"）":(pet.weight_kg?pet.weight_kg+" kg":"")],
    ["毛色 / 特征",pet.color],["芯片号",pet.chip_no],
    ["过敏 / 忌口",(pet.allergy||"无记录")+(confirmLabel(pet.allergy_status)?"（"+confirmLabel(pet.allergy_status)+"）":"")],
    ["既往重大疾病",pet.major_diseases?(pet.major_diseases+(confirmLabel(pet.major_diseases_status)?"（"+confirmLabel(pet.major_diseases_status)+"）":"")):""],
    ["特殊注意事项",pet.special_notes],
    ["常用医院 / 兽医",pet.vet_name],
    ["备注",pet.note]];
  if(includeContact){
    if(pet.vet_phone)basic.push(["兽医电话",pet.vet_phone]);
    if(e.name||e.phone)basic.push(["紧急联系人",[e.name,e.phone].filter(Boolean).join(" ")]);
    if(e.vet||e.vet_phone)basic.push(["紧急兽医",[e.vet,e.vet_phone].filter(Boolean).join(" ")]);
  }
  const sec=(title,head,body)=>`<h2>${title}</h2><table><tr>${head.map(h=>`<th>${h}</th>`).join("")}</tr>${body}</table>`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(pet.name)}的医疗档案</title>
<style>body{font-family:system-ui,"PingFang SC","Microsoft YaHei",sans-serif;color:#222;max-width:820px;margin:0 auto;padding:24px 18px 48px;line-height:1.6}
h1{font-size:26px;margin:0 0 4px}h2{font-size:18px;margin:26px 0 8px;border-bottom:2px solid #f0a832;padding-bottom:4px}
.sub{color:#777;font-size:13px}.allergy{background:#fdecec;color:#c0392b;font-weight:700;padding:10px 14px;border-radius:10px}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{border:1px solid #e5d9bd;padding:7px 9px;text-align:left;vertical-align:top}
th{background:#fff3da}.none{color:#999}img.report{width:100%;max-height:560px;object-fit:contain;border:1px solid #e5d9bd;border-radius:10px;background:#fff}@media print{body{padding:0}}</style></head><body>
<h1>🐾 ${esc(pet.name)}的医疗档案</h1>
<p class="sub">由宠物档案应用导出 · ${esc(fmt(nowIso()))} · 就医时给兽医看，记录为饲主自行填写</p>
${pet.allergy?`<p class="allergy">⚠ 过敏 / 忌口：${esc(pet.allergy)}${confirmLabel(pet.allergy_status)?"（"+esc(confirmLabel(pet.allergy_status))+"）":""}</p>`:""}
${pet.special_notes?`<p class="allergy" style="background:#fff3da;color:#92580a">📌 特殊注意事项：${esc(pet.special_notes)}</p>`:""}
${sec("基本信息",["项目","内容"],basic.filter(([,v])=>v).map(([k,v])=>`<tr><td style="width:30%">${esc(k)}</td><td>${esc(v)}</td></tr>`).join(""))}
${sec("疫苗记录",["疫苗","接种日期","下次日期","备注"],rows((pet.vaccines||[]).slice().sort(byDate),r=>`<tr><td>${esc(r.name)}</td><td>${esc(fmtDate(r.date))}</td><td>${r.next_date?esc(fmtDate(r.next_date)):""}</td><td>${esc(r.note||"")}</td></tr>`))}
${sec("驱虫记录",["驱虫药","类型 / 日期","下次日期","备注"],rows((pet.deworms||[]).slice().sort(byDate),r=>`<tr><td>${esc(r.name)}</td><td>${esc([r.kind,fmtDate(r.date)].filter(Boolean).join(" · "))}</td><td>${r.next_date?esc(fmtDate(r.next_date)):""}</td><td>${esc(r.note||"")}</td></tr>`))}
${sec("日常喂药",["药名","剂量 / 日期","下次日期","备注"],rows((pet.meds||[]).slice().sort(byDate),r=>`<tr><td>${esc(r.name)}</td><td>${esc([r.dose,fmtDate(r.start_date||r.date),medStatusOf(r),confirmLabel(r.confirmed_status),medHistoryText(r)].filter(Boolean).join(" · "))}</td><td>${r.next_date?esc(fmtDate(r.next_date)):""}</td><td>${esc([[r.prescriber_hospital,r.prescriber_vet].filter(Boolean).join(" · "),r.med_source,r.note].filter(Boolean).join("；"))}</td></tr>`))}
${sec("就诊记录",["日期 / 医院","原因","诊断与处理 / 复诊建议","花费"],rows((pet.visits||[]).slice().sort(byDate),r=>`<tr><td>${esc([fmtDate(r.date),r.hospital].filter(Boolean).join(" · "))}</td><td>${esc(r.reason||"")}</td><td>${esc([r.result,r.followup_advice?"复诊建议："+r.followup_advice:"",r.note].filter(Boolean).join("；"))}</td><td>${r.cost?esc(r.cost)+" 元":""}</td></tr>`))}
${sec("手术记录",["日期 / 医院","手术名称","手术情况 / 复诊建议","花费"],rows((pet.surgeries||[]).slice().sort(byDate),r=>`<tr><td>${esc([fmtDate(r.date),r.hospital].filter(Boolean).join(" · "))}</td><td>${esc(r.name||"")}</td><td>${esc([r.result,r.followup_advice?"复诊建议："+r.followup_advice:"",r.note].filter(Boolean).join("；"))}</td><td>${r.cost?esc(r.cost)+" 元":""}</td></tr>`))}
${sec("生病疗程（既往病史）",["病名 / 状态","开始日期","症状 / 用药 / 复诊","花费累计"],rows((pet.illnesses||[]).slice().sort(byDate),c=>{
  const detail=[...(c.symptoms||[]).map(x=>fmtDate(x.date)+" 症状："+x.text),
    ...(c.meds||[]).map(x=>"用药："+x.name+(x.dose?" "+x.dose:"")+"，一天"+x.times_per_day+"次吃"+x.days+"天"),
    ...(c.visits||[]).map(x=>fmtDate(x.date)+" 复诊"+(x.hospital?" "+x.hospital:"")+(x.result?"："+x.result:"")+(x.followup_advice?"；复诊建议："+x.followup_advice:""))].join("<br>");
  return `<tr><td>${esc(c.title)}（${esc(c.status||"治疗中")}）</td><td>${esc(fmtDate(c.start_date))}</td><td>${detail||"无详情"}</td><td>${courseTotal(c)} 元</td></tr>`;}))}
${sec("体重记录",["日期","体重","备注",""],rows(weights.slice().reverse(),r=>`<tr><td>${esc(fmtDate(r.date))}</td><td>${esc(r.weight_kg)} kg</td><td>${esc(r.note||"")}</td><td></td></tr>`))}
<h2>医疗报告照片（${reportPhotos.length} 张）</h2>
${reportPhotos.length?reportPhotos.map(a=>{const link=photoLink(pet,a);return `<p class="sub">${esc(a.category||"报告")} · ${esc(fmt(a.created_at))}${link?" · "+esc(link.label):""}${a.note?" · "+esc(a.note):""}</p><img class="report" src="${a.data_url}" alt="${esc(a.category||"报告照片")}">`;}).join("")
  :`<p class="sub">暂无报告照片。血常规、生化、影像、诊断报告、手术资料、疫苗证明照片存进照片页对应分类，导出时会自动带上。</p>`}
<p class="sub">医疗花费累计（就诊+手术+疗程）：${Math.round(totalCost*100)/100} 元。报告照片已包含在本文档中（血常规 / 生化 / 影像 / 诊断报告 / 手术资料 / 疫苗证明 / 就诊 / 证件 / 疫苗本分类），日常照片不带。</p>
</body></html>`;
}
async function exportMedical(){
  if(!currentPet)return;
  const pet=currentPet;
  const choice=await showChoiceModal({title:"导出医疗档案",text:`生成“${pet.name}”的完整医疗档案文件（基本信息、过敏、既往重大疾病、特殊注意事项、疫苗、驱虫、喂药、就诊、手术、疗程、体重，还有报告照片），可发给兽医或打印。要不要带上兽医电话和紧急联系人？`,
    choices:[{label:"带联系方式导出",value:"with"},{label:"不带联系方式导出",value:"without"}]});
  if(!choice)return;
  const html=medicalHtml(pet,choice==="with");
  const name=`pet-medical-${todayStr()}.html`;
  if(window.AndroidBackup&&window.AndroidBackup.exportFile){window.AndroidBackup.exportFile(html,name,"text/html");return;}
  if(window.AndroidBackup){window.AndroidBackup.exportBackup(html,name);return;}
  const a=document.createElement("a");
  a.href=URL.createObjectURL(new Blob([html],{type:"text/html"}));a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),4000);toast("医疗档案已导出");
}

// ===== 联网同步（可选，服务器地址由用户自己填写） =====
function syncCfg(){if(!db._sync)db._sync={server:"",username:"",token:"",auto:false,version:0,dirty:false,lastSync:""};return db._sync;}
function setSyncStatus(msg){const e=$("#syncStatus");if(e)e.textContent=msg;}
function renderSync(){
  renderBackupStatus();
  if(!viewEl("syncServer"))return; // 备份页还没建（自动备份先跑）就不碰 DOM
  const c=syncCfg();const logged=!!c.token;
  if(document.activeElement!==$("#syncServer"))$("#syncServer").value=c.server||"";
  if(document.activeElement!==$("#syncUsername"))$("#syncUsername").value=c.username||"";
  $("#syncAuto").checked=!!c.auto;
  $("#accountName").textContent=logged?c.username:"不用注册也能用";
  $("#accountAvatar").textContent=logged?(c.username||"?").slice(0,1).toUpperCase():"?";
  $("#syncPasswordWrap").hidden=logged;
  $("#syncAuthActions").hidden=logged;
  $("#syncNowBtn").hidden=!logged;
  $("#syncLogoutBtn").hidden=!logged;
  if(logged)setSyncStatus(`换手机备份已开启 · 备份版本 ${c.version}${c.conflictPending?" · 刚导入备份，备份前需确认保留哪份":c.dirty?" · 有还没备份的修改":" · 已备份好"}${c.lastSync?" · 上次备份 "+fmt(c.lastSync):""}`);
  else setSyncStatus("数据只存在这台手机上，不用注册、不用联网。换手机前导出上面的备份就行。");
}
function persistSync(){saveDb(false);renderSync();}
function scheduleAutoSync(){
  const c=db._sync;if(!c||!c.auto||!c.token||c.conflictPending)return;
  clearTimeout(syncTimer);syncTimer=setTimeout(()=>{syncNow().catch(()=>{});},3000);
}
async function syncApi(path,options={}){
  const c=syncCfg();const server=(c.server||"").replace(/\/+$/,"");
  if(!server)throw new Error("请先在高级选项里填备份地址，不懂就不用填");
  let res;
  try{
    res=await fetch(server+path,{method:options.method||"GET",
      headers:{"content-type":"application/json",...(c.token?{authorization:"Bearer "+c.token}:{})},
      body:options.body?JSON.stringify(options.body):undefined});
  }catch(e){throw new Error("连不上备份服务，检查地址和网络。这台手机上的数据不受影响。");}
  let body={};try{body=await res.json();}catch(e){}
  if(!res.ok){const err=new Error(body.error||("备份服务返回 "+res.status));err.status=res.status;err.serverVersion=body.serverVersion;throw err;}
  return body;
}
function readSyncInputs(){
  const c=syncCfg();
  c.server=$("#syncServer").value.trim();c.username=$("#syncUsername").value.trim();c.auto=$("#syncAuto").checked;
  return {c,password:$("#syncPassword").value};
}
function validServer(server){return /^https:\/\/[^\s]+$/i.test(server||"");}
async function syncAuth(kind){
  const {c,password}=readSyncInputs();
  if(!c.server||!c.username||!password){toast("备份地址、账号、密码都要填");return;}
  if(!validServer(c.server)){toast("备份地址必须以 https:// 开头，保护账号密码");setSyncStatus("备份地址必须以 https:// 开头。");return;}
  if(!/^[A-Za-z0-9_]{3,32}$/.test(c.username)){toast("账号用 3 到 32 位字母、数字或下划线");return;}
  if(password.length<8){toast("密码至少 8 位");return;}
  try{
    setSyncStatus(kind==="register"?"正在新建账号…":"正在开启换手机备份…");
    const prevAccount=c._account||"";
    const r=await syncApi("/api/"+kind,{method:"POST",body:{username:c.username,password}});
    // 换账号/换服务器时云端版本号作废，避免拿旧版本去比新账号
    if(prevAccount&&prevAccount!==c.server+"|"+c.username){c.version=0;c.dirty=db.pets.length>0;}
    c._account=c.server+"|"+c.username;
    c.token=r.token;$("#syncPassword").value="";persistSync();
    toast(kind==="register"?"账号建好，换手机备份已开启":"换手机备份已开启");
    renderSync();
    await syncNow();renderSync();
  }catch(e){setSyncStatus(e.message);toast(e.message);}
}
function isOtherAppData(data){return !!(data&&Array.isArray(data.cases)&&!Array.isArray(data.pets));}
async function pushData(baseVersion){
  const c=syncCfg();const payload={app:"pet-personal",pets:db.pets,emergency:db.emergency||{}};
  // 用照片文本长度估大小，避免整库多序列化一遍
  let est=1024;for(const p of db.pets)for(const a of p.photos||[])est+=(a.data_url||"").length;
  if(est>4*1024*1024)throw new Error("数据超过4MB，多半是照片太大，删减后再备份");
  const r=await syncApi("/api/sync",{method:"PUT",body:{baseVersion:baseVersion??c.version,data:payload}});
  c.version=r.version;c.dirty=false;c.conflictPending=false;c.lastSync=r.updatedAt||nowIso();persistSync();
}
async function pullData(){
  const c=syncCfg();const r=await syncApi("/api/sync");
  if(isOtherAppData(r.data))throw new Error("这个账号里是其他应用的数据，不能备份到这里。请换一个账号。");
  if(r.data&&Array.isArray(r.data.pets)){
    applyingRemote=true;db.pets=sanitizePets(r.data.pets);
    if(r.data.emergency&&typeof r.data.emergency==="object")db.emergency=r.data.emergency;
    applyingRemote=false;renderEmergency();
  }
  c.version=r.version;c.dirty=false;c.conflictPending=false;c.lastSync=nowIso();persistSync();showTab("pets");
  return r;
}
let syncing=false;
async function syncNow(){
  const c=syncCfg();
  if(syncing)return;
  if(!c.token){setSyncStatus("还没开启换手机备份。这台手机上的数据不受影响。");return;}
  if(!validServer(c.server)){setSyncStatus("备份地址必须以 https:// 开头，已停止备份。");return;}
  syncing=true;
  const cf0=viewEl("syncConflict");if(cf0)cf0.hidden=true;
  try{
    setSyncStatus("正在备份…");
    const r=await syncApi("/api/sync");
    if(isOtherAppData(r.data)){
      setSyncStatus("这个账号里是其他应用的数据，已停止备份。请关闭后换一个账号。");
      toast("账号数据对不上，换个账号");
      return;
    }
    if(c.conflictPending&&r.version>0){
      // 刚导入备份：云端还有一份，先让用户选，不直接覆盖任何一边
      {const cf=viewEl("syncConflict");if(cf)cf.hidden=false;}
      setSyncStatus("刚导入了备份：这台手机是导入的数据，备份里还有一份。请选择保留哪一份，不会直接覆盖。");
      return;
    }
    if(c.dirty&&r.version>c.version){
      // 两边都改过：不自动覆盖，让用户选保留哪份
      {const cf=viewEl("syncConflict");if(cf)cf.hidden=false;}
      setSyncStatus("这台手机和备份里都改过，请选择保留哪一份。");
      return;
    }
    if(c.dirty){await pushData(r.version);setSyncStatus(`备份完成 · 备份版本 ${c.version} · ${fmt(c.lastSync)}`);toast("备份完成");return;}
    if(r.version>c.version){await pullData();toast("已从备份恢复最新数据");}
    else if(r.version===0&&db.pets.length){c.dirty=true;await pushData(0);toast("这台手机的数据已备份好");}
    else{setSyncStatus(`备份已是最新 · 备份版本 ${c.version}`);}
  }catch(e){
    if(e.status===409){{const cf=viewEl("syncConflict");if(cf)cf.hidden=false;}setSyncStatus("备份里的数据已被其他手机更新，请选择保留哪一份。");}
    else if(e.status===401){c.token="";persistSync();setSyncStatus("登录过期了，请重新登录开启。");}
    else setSyncStatus(e.message);
  }finally{syncing=false;}
}
function initNav(){
  const go=async name=>{if(await confirmLeaveDetail())showTab(name);};
  $("#navPets").addEventListener("click",()=>go("pets"));
  $("#navRemind").addEventListener("click",()=>go("remind"));
  $("#navSync").addEventListener("click",()=>go("sync"));
  $("#navSettings").addEventListener("click",()=>go("settings"));
}
function initSync(){
  renderSync();
  $("#adoptTipsBtn").addEventListener("click",()=>{const t=$("#adoptTips");t.hidden=!t.hidden;$("#adoptTipsBtn").textContent=t.hidden?"领养防骗提示":"收起领养防骗提示";});
  $("#syncRegisterBtn").addEventListener("click",()=>syncAuth("register"));
  $("#syncLoginBtn").addEventListener("click",()=>syncAuth("login"));
  $("#syncNowBtn").addEventListener("click",()=>{readSyncInputs();persistSync();syncNow();});
  $("#syncAuto").addEventListener("change",()=>{readSyncInputs();persistSync();if(syncCfg().auto)syncNow();});
  $("#syncLogoutBtn").addEventListener("click",async()=>{
    try{await syncApi("/api/logout",{method:"POST",body:{}});}catch(e){}
    const c=syncCfg();c.token="";persistSync();toast("已关闭换手机备份，这台手机上的数据还在");
  });
  $("#syncKeepLocalBtn").addEventListener("click",async()=>{
    try{const r=await syncApi("/api/sync");
      if(isOtherAppData(r.data)){setSyncStatus("这个账号里是其他应用的数据，不能覆盖。换个账号。");return;}
      await pushData(r.version);$("#syncConflict").hidden=true;toast("已保留这台手机的数据并覆盖备份");}
    catch(e){setSyncStatus(e.message);}
  });
  $("#syncKeepCloudBtn").addEventListener("click",async()=>{
    try{await pullData();$("#syncConflict").hidden=true;toast("已保留备份里的数据");}
    catch(e){setSyncStatus(e.message);}
  });
}

// 拍照同时存相册开关：主页和详情页两个开关同步，默认开
function saveToAlbumOn(){return !db._photo||db._photo.saveToAlbum!==false;}
function syncAlbumSwitches(){for(const id of ["saveAlbumHome","saveAlbumDetail","saveAlbumSettings"]){const el=document.getElementById(id);if(el)el.checked=saveToAlbumOn();}}
function bindAlbumSwitch(id){const el=document.getElementById(id);if(!el||el.dataset.bound)return;el.dataset.bound="1";el.checked=saveToAlbumOn();
  el.addEventListener("change",()=>{if(!db._photo)db._photo={};db._photo.saveToAlbum=el.checked;saveDb();syncAlbumSwitches();
    toast(el.checked?"拍照会同时存一份带水印的到相册“宠物档案”文件夹":"拍照只存进档案，不存相册");});}
// ===== 水印拍照 =====
async function addWatermark(dataUrl, locationText, pet){
  pet=pet||currentPet;
  const img=new Image();
  await new Promise((res,rej)=>{img.onload=res;img.onerror=rej;img.src=dataUrl;});
  const iw=img.naturalWidth||img.width, ih=img.naturalHeight||img.height;
  const maxW=1280, scale=Math.min(1,maxW/Math.max(iw,ih));
  const w=Math.max(1,Math.round(iw*scale)), h=Math.max(1,Math.round(ih*scale));
  const canvas=document.createElement("canvas");canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext("2d");ctx.drawImage(img,0,0,w,h);
  const now=new Date();
  const timeText=`${now.getFullYear()}-${pad2(now.getMonth()+1)}-${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
  // 第一行是档案归属，不是说照片里拍的是这只宠物
  const lines=[`${pet?.name||"宠物"}的档案`, timeText, locationText||"地点未获取"];
  const fs=Math.max(26,Math.round(w*0.042)), lh=Math.round(fs*1.45), padX=Math.round(w*0.035);
  const barH=lh*lines.length+Math.round(fs*0.9);
  ctx.fillStyle="rgba(0,0,0,0.72)";ctx.fillRect(0,h-barH,w,barH);
  ctx.fillStyle="#fff";ctx.font=`600 ${fs}px system-ui,sans-serif`;
  ctx.shadowColor="rgba(0,0,0,.55)";ctx.shadowBlur=4;
  lines.forEach((line,i)=>ctx.fillText(line,padX,h-barH+lh*(i+1)-Math.round(fs*0.25)));
  const out=canvas.toDataURL("image/jpeg",0.82);
  return {data_url:out,size:Math.round(out.length*3/4),timeText};
}
window.__onPhotoTaken=async function(dataUrl, locationText){
  if(pendingNewPetName){
    const name=pendingNewPetName;pendingNewPetName=null;
    try{
      toast("正在加水印…");
      const wm=await addWatermark(dataUrl, locationText||"", {name});
      let albumMsg="";
      if(saveToAlbumOn()&&window.AndroidCamera?.savePhotoToAlbum){
        try{albumMsg=window.AndroidCamera.savePhotoToAlbum(wm.data_url,"水印照片_"+wm.timeText.replace(/[: ]/g,"-")+".jpg")?"，相册“宠物档案”文件夹也存了一份":"（相册没存上，档案里有）";}
        catch(e){albumMsg="（相册没存上，档案里有）";}
      }
      finishNewPet(name,{id:uid(),filename:"水印照片_"+wm.timeText.replace(/[: ]/g,"-")+".jpg",
        content_type:"image/jpeg",category:"日常",link_type:"",link_id:"",illness_id:"",
        note:"建档照片 · 水印拍照"+(locationText?" · "+locationText:""),created_at:nowIso(),size:wm.size,data_url:wm.data_url});
      if(albumMsg)toast("照片已作封面"+albumMsg,4200);
    }catch(e){toast("照片处理失败，没建档，可不加照片直接建档",4200);addPetPhotoChoice(name);}
    return;
  }
  // 主页拍照存进选好的那只；详情页拍照存进当前打开的这只
  const fromHome=!!pendingPhotoPet;
  const target=pendingPhotoPet||currentPet;
  pendingPhotoPet=null;
  if(!target||!db.pets.some(p=>p.id===target.id)){toast("这只宠物的档案不在了，照片没存上");return;}
  try{
    toast("正在加水印…");
    const wm=await addWatermark(dataUrl, locationText||"", target);
    const pf=fromHome?null:viewEl("photoForm");
    const chosenCat=pf?.elements?.namedItem("category")?.value;
    const chosenNote=pf?.elements?.namedItem("note")?.value?.trim();
    const camLink=(!fromHome&&openCourseId)?{link_type:"illness",link_id:openCourseId}
      :parsePhotoLink(pf?.elements?.namedItem("link_target")?.value||"");
    ensureArrays(target).photos.push({id:uid(),filename:"水印照片_"+wm.timeText.replace(/[: ]/g,"-")+".jpg",
      content_type:"image/jpeg",category:(!fromHome&&openCourseId)?"生病":(chosenCat||"日常"),
      link_type:camLink.link_type,link_id:camLink.link_id,illness_id:camLink.link_type==="illness"?camLink.link_id:"",
      note:(chosenNote?chosenNote+" · ":"")+"水印拍照"+(locationText?" · "+locationText:""),
      created_at:nowIso(),size:wm.size,data_url:wm.data_url});
    target.updated_at=nowIso();saveDb();
    let albumMsg="";
    if(saveToAlbumOn()&&window.AndroidCamera?.savePhotoToAlbum){
      try{albumMsg=window.AndroidCamera.savePhotoToAlbum(wm.data_url,"水印照片_"+wm.timeText.replace(/[: ]/g,"-")+".jpg")?"，相册“宠物档案”文件夹也存了一份":"（相册没存上，档案里有）";}
      catch(e){albumMsg="（相册没存上，档案里有）";}
    }
    if(currentPet&&currentPet.id===target.id&&viewEl("detailView")&&!viewEl("detailView").hidden)renderPhotos();
    else if(!$("#listView").hidden)loadPets();
    toast(`✓ 水印照片已存进“${target.name}”的档案${albumMsg}${locationText?"":"（没取到地点）"}，点这里查看`,6000,()=>openPhotos(target));
  }catch(e){toast("照片处理失败，再拍一张",4200);}
};
window.__onPhotoError=function(msg){
  pendingPhotoPet=null;
  if(pendingNewPetName){const name=pendingNewPetName;pendingNewPetName=null;toast(msg||"拍照取消");addPetPhotoChoice(name);return;}
  toast(msg||"拍照取消");
};
window.__onPhotoLocating=function(){toast("正在定位加水印，室内定位慢，稍等几秒…",9000);};
// 应用内拍照：先说清为什么要相机权限再申请；被拒且不再弹窗时引导去设置开
let cameraPermResolve=null;
window.__onCameraPermission=function(granted){
  if(cameraPermResolve){cameraPermResolve(!!granted);cameraPermResolve=null;}
};
async function ensureCameraPermission(){
  if(!window.AndroidCamera||!window.AndroidCamera.cameraPermissionState)return false;
  const state=window.AndroidCamera.cameraPermissionState();
  if(state==="granted")return true;
  if(state==="blocked"){
    const go=await showModal({title:"相机权限没开",text:"之前拒绝了相机权限，系统不再弹窗。点“去设置”，在权限里打开相机，回来就能拍照存档。其他功能不受影响。",okText:"去设置"});
    if(go&&window.AndroidCamera.openAppSettings)window.AndroidCamera.openAppSettings();
    return false;
  }
  const ok=await showModal({title:"需要相机权限",text:"拍照存档要在应用里打开摄像头，给宠物拍照并加水印。照片只存在这台手机的档案里，不上传。",okText:"去授权"});
  if(!ok)return false;
  const granted=await new Promise(res=>{
    cameraPermResolve=res;
    window.AndroidCamera.requestCameraPermission();
    setTimeout(()=>{if(cameraPermResolve){cameraPermResolve=false;res(false);}},60000);
  });
  if(!granted){
    if(window.AndroidCamera.cameraPermissionState()==="blocked"){
      const go=await showModal({title:"相机权限被拒绝",text:"没给相机权限拍不了照。想拍的话点“去设置”，在权限里打开相机。",okText:"去设置"});
      if(go&&window.AndroidCamera.openAppSettings)window.AndroidCamera.openAppSettings();
    }else toast("没给相机权限，拍不了照");
  }
  return granted;
}
// 拍照前问一次定位：申请精确定位带镇村地点，不给也能拍；说过不带就不再问
let locationPermResolve=null;
async function ensureLocationForPhoto(){
  if(!window.AndroidCamera?.locationPermissionState)return false;
  const state=window.AndroidCamera.locationPermissionState();
  if(state==="granted")return true;
  if(state==="declined"||state==="blocked")return false;
  const ok=await showModal({title:"水印带上地点？",
    text:"允许精确定位后，拍照水印会带上地点，精确到省、市、区、镇、村。位置只写进这张照片的水印里，不上传。系统弹窗里请选“精确”。不允许也能拍，只是水印不带地点。",
    okText:"去授权",cancelText:"不带地点"});
  if(!ok){window.AndroidCamera.declineLocationPrompt?.();return false;}
  return await new Promise(res=>{
    locationPermResolve=res;
    window.AndroidCamera.requestLocation();
    setTimeout(()=>{if(locationPermResolve){locationPermResolve=null;res(false);}},60000);
  });
}
async function startInAppPhoto(pet){
  if(!window.AndroidCamera){toast("拍照功能要在应用里用");pendingPhotoPet=null;return false;}
  if(!(await ensureCameraPermission())){pendingPhotoPet=null;return false;}
  await ensureLocationForPhoto();
  window.AndroidCamera.takePhoto(pet?.name||"");
  return true;
}
// 主页拍照：没档案先建档，只有一只直接拍，多只先选
async function homePhotoFlow(){
  if(!db.pets.length){toast("还没有宠物档案，先点右上角“添加”建档再拍照",4200);return;}
  let pet=db.pets[0];
  if(db.pets.length>1){
    const id=await showChoiceModal({title:"拍给哪只宠物？",text:"照片带水印存进选中的档案，分类默认“日常”。",
      choices:db.pets.map(p=>({label:`${p.name}${[p.species,p.breed].filter(Boolean).length?" · "+[p.species,p.breed].filter(Boolean).join(" · "):""}`,value:p.id}))});
    if(id===null||id===undefined)return;
    pet=findPet(id);if(!pet)return;
  }
  pendingPhotoPet=pet;
  startInAppPhoto(pet);
}
function initPhoto(){
  bindAlbumSwitch("saveAlbumDetail");syncAlbumSwitches();
  $("#photoBtn").addEventListener("click",()=>{
    if(!currentPet){toast("先打开一只宠物的档案再拍照");return;}
    pendingPhotoPet=null;
    startInAppPhoto(currentPet);
  });
  $("#galleryBtn").addEventListener("click",()=>{
    $("#photoForm").elements.namedItem("file").click();
  });
  $("#locationBtn").addEventListener("click",async()=>{
    if(!window.AndroidCamera){toast("定位功能要在应用里用");return;}
    if(window.AndroidCamera.locationPermissionState?.()==="blocked"){
      const go=await showModal({title:"定位权限没开",text:"之前拒绝了定位权限，系统不再弹窗。点“去设置”，在权限里把位置改成精确，回来拍照就能带镇村地点。不开也能拍，只是不带地点。",okText:"去设置"});
      if(go)window.AndroidCamera.openAppSettings?.();
      return;
    }
    window.AndroidCamera.requestLocation();
  });
  $$("#photoFilter button").forEach(b=>b.addEventListener("click",()=>{
    photoFilter=b.dataset.photoFilter;
    $$("#photoFilter button").forEach(x=>x.classList.toggle("active",x===b));
    renderPhotos();
  }));
}
window.__onLocationResult=function(granted){
  if(locationPermResolve){locationPermResolve(!!granted);locationPermResolve=null;}
  toast(granted?"精确定位已开启，拍照会带镇村地点":"没开精确定位，拍照水印不带镇村地点");
  if(granted){const lb=viewEl("locationBtn");if(lb)lb.textContent="定位水印已开启 ✓";}
  renderSettingsLocation();
};

function renderEmergency(){
  const e=db.emergency||{};
  const set=(id,v)=>{const el=$(id);if(el&&document.activeElement!==el)el.value=v||"";};
  set("#emgVet",e.vet);set("#emgVetPhone",e.vet_phone);set("#emgName",e.name);set("#emgPhone",e.phone);
  set("#setEmgVet",e.vet);set("#setEmgVetPhone",e.vet_phone);set("#setEmgName",e.name);set("#setEmgPhone",e.phone);
  const vc=$("#emgVetCall"),cc=$("#emgCall");
  if(vc){vc.hidden=!e.vet_phone;if(e.vet_phone)vc.href="tel:"+String(e.vet_phone).replace(/[^0-9+]/g,"");}
  if(cc){cc.hidden=!e.phone;if(e.phone)cc.href="tel:"+String(e.phone).replace(/[^0-9+]/g,"");}
  const det=document.getElementById("emergencyDetails");
  if(det&&(e.vet_phone||e.phone))det.open=true;
}
function initEmergency(){
  renderEmergency();
  $("#emgSaveBtn").addEventListener("click",()=>{
    db.emergency={vet:$("#emgVet").value.trim(),vet_phone:$("#emgVetPhone").value.trim(),
      name:$("#emgName").value.trim(),phone:$("#emgPhone").value.trim()};
    saveDb();renderEmergency();toast("紧急联系已保存");
  });
}

// ===== 生病疗程 =====
function courseTotal(c){
  let total=0;
  for(const v of c.visits||[])total+=Number(v.cost)||0;
  for(const m of c.meds||[])total+=Number(m.cost)||0;
  return Math.round(total*100)/100;
}
function renderIllness(){
  const box=$("#illnessList");if(!box||!currentPet)return;
  ensureArrays(currentPet);
  const list=currentPet.illnesses.slice().sort((a,b)=>String(b.start_date).localeCompare(String(a.start_date)));
  if(!list.length){box.innerHTML=`<p class="hint">暂无疗程。生病时建一个，症状、吃药、复诊都记在里面。</p>`;return;}
  box.innerHTML=list.map(c=>{
    const open=openCourseId===c.id;
    const today=courseMedsToday(c);
    const photos=(currentPet.photos||[]).filter(a=>photoLinkValue(a)==="illness:"+c.id);
    let inner="";
    if(open){
      const symptoms=(c.symptoms||[]).slice().sort((a,b)=>String(b.date).localeCompare(String(a.date)));
      const visits=(c.visits||[]).slice().sort((a,b)=>String(b.date).localeCompare(String(a.date)));
      inner=`
      <h3 class="sub">症状变化</h3>
      <form class="grid" data-course-form="symptom" data-course="${c.id}">
        <label>日期<input name="date" type="date" value="${todayStr()}"></label>
        <label>症状<input name="text" placeholder="如 今天不拉了，精神好点" required></label>
        <button type="submit">记一条</button></form>
      <div class="rec-list">${symptoms.length?symptoms.map(s=>`<div class="rec"><div class="rec-main"><h3>${esc(s.text)}</h3><span class="meta">${esc(fmtDate(s.date))}</span></div><button type="button" class="danger" data-del-symptom="${c.id}:${s.id}">删除</button></div>`).join(""):`<p class="hint">还没记症状。</p>`}</div>
      <h3 class="sub">吃药打卡</h3>
      <form class="grid" data-course-form="med" data-course="${c.id}">
        <label>药名<input name="name" required placeholder="如 益生菌"></label>
        <label>剂量<input name="dose" placeholder="如 一次半片"></label>
        <label>一天几次<select name="times_per_day"><option>1</option><option selected>2</option><option>3</option><option>4</option></select></label>
        <label>吃几天<input name="days" type="number" min="1" max="90" value="7"></label>
        <label>开始日期<input name="start_date" type="date" value="${todayStr()}"></label>
        <label>药费（元）<input name="cost" type="number" min="0" step="0.01"></label>
        <label>确认情况<select name="confirmed_status"><option value="unconfirmed" selected>未确认（主人自记）</option><option value="confirmed">已确认（兽医确诊）</option></select></label>
        <button class="primary" type="submit">加一种药</button></form>
      <div class="rec-list">${(c.meds||[]).length?(c.meds||[]).map(m=>{
        const t=today.find(x=>x.med.id===m.id);
        const end=addDays(m.start_date||c.start_date,(Number(m.days)||1)-1);
        const totalSlots=medSlots(m.times_per_day).length*(Number(m.days)||1);
        let doneCount=0;for(const v of Object.values(m.checks||{}))doneCount+=v.length;
        return `<div class="rec"><div class="rec-main"><h3>${esc(m.name)}${m.dose?" · "+esc(m.dose):""}</h3>
        <span class="meta">一天${esc(m.times_per_day)}次 · 吃${esc(m.days)}天 · ${esc(fmtDate(m.start_date))} 到 ${esc(fmtDate(end))} · 已打卡 ${doneCount}/${totalSlots}${m.cost?" · 药费 "+esc(m.cost)+" 元":""}</span>
        ${t?`<span class="med-check">${t.slots.map(s=>`<label><input type="checkbox" data-med-check="${c.id}:${m.id}:${s}" ${t.done.includes(s)?"checked":""}>${s}</label>`).join("")}</span>`
           :`<span class="meta">${todayStr()>end?"已吃完":"还没开始，还有 "+daysUntil(m.start_date||c.start_date)+" 天"}</span>`}
        </div><button type="button" class="danger" data-del-coursemed="${c.id}:${m.id}">删除</button></div>`;}).join(""):`<p class="hint">还没加药。</p>`}</div>
      <h3 class="sub">复诊</h3>
      <form class="grid" data-course-form="visit" data-course="${c.id}">
        <label>日期<input name="date" type="date" value="${todayStr()}"></label>
        <label>医院<input name="hospital"></label>
        <label>检查 / 处理<input name="result" placeholder="如 血常规正常，继续吃药"></label>
        <label>花费（元）<input name="cost" type="number" min="0" step="0.01"></label>
        <label>下次复诊<input name="next_date" type="date"></label>
        <label>复诊建议<input name="followup_advice" placeholder="如 两周后复查、指标正常停药"></label>
        <button class="primary" type="submit">记一次复诊</button></form>
      <div class="rec-list">${visits.length?visits.map(v=>`<div class="rec"><div class="rec-main"><h3>${esc(fmtDate(v.date))}${v.hospital?" · "+esc(v.hospital):""}</h3>
        <span class="meta">${esc([v.result,v.followup_advice?"复诊建议："+v.followup_advice:"",v.cost?"花费 "+v.cost+" 元":"",v.next_date?"下次复诊 "+fmtDate(v.next_date):""].filter(Boolean).join(" · "))}</span>
        ${v.next_date?dueBadge(v.next_date):""}</div><button type="button" class="danger" data-del-coursevisit="${c.id}:${v.id}">删除</button></div>`).join(""):`<p class="hint">还没记复诊。</p>`}</div>
      <h3 class="sub">检查照片</h3>
      <p class="hint">${photos.length?`已关联 ${photos.length} 张（${[...new Set(photos.map(a=>a.category||"日常"))].join("、")}），在照片页看，导出医疗档案会带上。`:"化验单、检查照片存这里，选血常规/生化/影像等分类并关联到这个疗程。"}</p>
      <div class="form-actions"><button type="button" data-course-photo="${c.id}">📷 拍检查照片</button>
      <button type="button" class="danger" data-del-course="${c.id}">删除疗程</button></div>`;
    }
    return `<div class="course">
      <div class="course-head"><h3>${esc(c.title)}</h3>
      <span class="badge ${c.status==="痊愈"?"gray":c.status==="好转"?"warn":"over"}">${esc(c.status||"治疗中")}</span>
      <button type="button" data-toggle-course="${c.id}">${open?"收起":"打开"}</button></div>
      <p class="hint">${esc(fmtDate(c.start_date))} 开始${c.start_date&&daysSince(c.start_date)>=0?" · "+(c.status==="痊愈"?"已持续":"第 "+(daysSince(c.start_date)+1)+" 天"):""} · 花费累计 ${courseTotal(c)} 元${today.some(t=>t.left.length)?" · 今天还有药没吃":""}</p>
      ${open?`<label>状态<select data-course-status="${c.id}">
        ${["治疗中","好转","痊愈"].map(s=>`<option ${c.status===s?"selected":""}>${s}</option>`).join("")}</select></label>`:""}
      ${inner}</div>`;
  }).join("");
  $$("[data-toggle-course]").forEach(b=>b.addEventListener("click",()=>{
    openCourseId=openCourseId===Number(b.dataset.toggleCourse)?null:Number(b.dataset.toggleCourse);renderIllness();
  }));
  $$("[data-course-status]").forEach(sel=>sel.addEventListener("change",()=>{
    const c=currentPet.illnesses.find(x=>x.id===Number(sel.dataset.courseStatus));
    if(c){c.status=sel.value;currentPet.updated_at=nowIso();saveDb();renderIllness();toast("状态已更新");}
  }));
  $$("[data-course-form]").forEach(f=>f.addEventListener("submit",e=>{
    e.preventDefault();
    const c=currentPet.illnesses.find(x=>x.id===Number(f.dataset.course));if(!c)return;
    const data=formObj(f);const kind=f.dataset.courseForm;
    if(kind==="symptom"){(c.symptoms=c.symptoms||[]).push(Object.assign({id:uid()},data));}
    if(kind==="med"){const rec=Object.assign({id:uid(),checks:{},status:"正在服用"},data);medAddHistory(rec,"新建用药记录",currentPet);(c.meds=c.meds||[]).push(rec);}
    if(kind==="visit"){(c.visits=c.visits||[]).push(Object.assign({id:uid()},data));}
    currentPet.updated_at=nowIso();saveDb();renderIllness();toast("已记上");
  }));
  $$("[data-med-check]").forEach(cb=>cb.addEventListener("change",()=>{
    const [cid,mid,slot]=cb.dataset.medCheck.split(":");
    const c=currentPet.illnesses.find(x=>x.id===Number(cid));
    const m=c&&(c.meds||[]).find(x=>x.id===Number(mid));if(!m)return;
    m.checks=m.checks||{};const arr=m.checks[todayStr()]||[];
    m.checks[todayStr()]=cb.checked?[...new Set([...arr,slot])]:arr.filter(s=>s!==slot);
    currentPet.updated_at=nowIso();saveDb();
  }));
  const del=(attr,key,label)=>$$(`[${attr}]`).forEach(b=>b.addEventListener("click",async()=>{
    if(!await askConfirm(`删除这条${label}？`))return;
    const [cid,rid]=b.getAttribute(attr).split(":").map(Number);
    const pet=currentPet;if(!pet)return;
    const c=pet.illnesses.find(x=>x.id===cid);if(!c)return;
    const idx=(c[key]||[]).findIndex(x=>x.id===rid);if(idx<0)return;
    const removed=c[key][idx];
    c[key]=c[key].filter(x=>x.id!==rid);
    pet.updated_at=nowIso();saveDb();renderIllness();
    showUndo(`已删除${label}`,()=>{
      if(!c[key].some(x=>x.id===removed.id))c[key].splice(Math.min(idx,c[key].length),0,removed);
      pet.updated_at=nowIso();saveDb();if(currentPet===pet)renderIllness();
    });
  }));
  del("data-del-symptom","symptoms","症状");del("data-del-coursemed","meds","药");del("data-del-coursevisit","visits","复诊");
  $$("[data-del-course]").forEach(b=>b.addEventListener("click",async()=>{
    if(!await askConfirm("删除整个疗程？","症状、吃药、复诊记录都会删，照片保留。删除后 8 秒内可撤销。"))return;
    const pet=currentPet;if(!pet)return;
    const idx=pet.illnesses.findIndex(x=>x.id===Number(b.dataset.delCourse));if(idx<0)return;
    const removed=pet.illnesses[idx];
    pet.illnesses=pet.illnesses.filter(x=>x.id!==removed.id);
    openCourseId=null;pet.updated_at=nowIso();saveDb();renderIllness();
    showUndo("已删除疗程",()=>{
      if(!pet.illnesses.some(x=>x.id===removed.id))pet.illnesses.splice(Math.min(idx,pet.illnesses.length),0,removed);
      pet.updated_at=nowIso();saveDb();if(currentPet===pet)renderIllness();
    });
  }));
  $$("[data-course-photo]").forEach(b=>b.addEventListener("click",()=>{
    openCourseId=Number(b.dataset.coursePhoto);switchTab("photos");
    const sel=$("#photoForm").elements.namedItem("category");if(sel)sel.value="生病";
    toast("点拍照或从相册选，会存进这个疗程");
  }));
}
function initIllness(){
  $("#illnessForm").addEventListener("submit",e=>{
    e.preventDefault();if(!currentPet)return;
    const data=formObj(e.currentTarget);
    const c={id:uid(),title:data.title.trim(),start_date:data.start_date||todayStr(),
      status:"治疗中",symptoms:[],meds:[],visits:[]};
    ensureArrays(currentPet).illnesses.push(c);openCourseId=c.id;
    currentPet.updated_at=nowIso();saveDb();e.currentTarget.reset();renderIllness();
    toast("疗程已建，记症状、加药都在下面");
  });
}

// ===== 本地备份导出 / 导入 =====
function backupPayload(){
  return {app:"pet-personal",backup_version:1,app_version:APP_VERSION,exported_at:nowIso(),pets:db.pets,emergency:db.emergency||{}};
}
function countBackupData(pets){
  let records=0,photos=0;const names=[];
  for(const pet of pets){
    if(!pet||typeof pet!=="object")continue;
    names.push(String(pet.name||"未命名"));
    for(const k of ["vaccines","deworms","meds","visits","surgeries","weights","cares","breedings","illnesses","custom_reminders","daily_logs","supplies","purchases","food_logs","behavior_logs","insurances","claims","lost_events","documents"])
      if(Array.isArray(pet[k]))records+=pet[k].length;
    for(const c of pet.illnesses||[]){
      if(!c||typeof c!=="object")continue;
      for(const k of ["symptoms","meds","visits"])if(Array.isArray(c[k]))records+=c[k].length;
    }
    if(Array.isArray(pet.photos))photos+=pet.photos.length;
  }
  return {pets:names.length,records,photos,names};
}
// 导入前校验：应用标识、备份版本、结构。旧备份（1.2.x 导出）同样带标识和版本 1，可正常导入。
function validateBackup(data){
  if(!data||typeof data!=="object"||Array.isArray(data))throw new Error("这不是宠物档案备份文件");
  if(data.app!=="pet-personal")throw new Error("这不是宠物档案的备份文件（应用标识对不上），已取消导入");
  const v=data.backup_version;
  if(v!==undefined&&v!==null){
    if(!Number.isFinite(Number(v))||Number(v)<1)throw new Error("备份版本不对，已取消导入");
    if(Number(v)>1)throw new Error("这份备份是更新版本的应用导出的，先升级宠物档案再导入");
  }
  if(!Array.isArray(data.pets))throw new Error("备份里没有宠物档案数据，已取消导入");
  // 结构深查：坏条目直接报错取消，不静默丢弃；照片坏链单独计数，预览里明示
  let invalidPhotos=0,oversizedPhotos=0;
  for(const pet of data.pets){
    if(!pet||typeof pet!=="object"||Array.isArray(pet))
      throw new Error("备份里有损坏的宠物档案条目，已取消导入，本机数据没动");
    for(const k of RECORD_KEYS)
      if(pet[k]!==undefined&&!Array.isArray(pet[k]))
        throw new Error("备份里“"+(pet.name||"未命名")+"”的记录结构损坏，已取消导入，本机数据没动");
    for(const a of pet.photos||[]){
      if(!a||typeof a!=="object"){invalidPhotos++;continue;}
      const problem=photoDataUrlProblem(a.data_url); // 与清洗同一规则，校验通过的不会导入时被删
      if(problem==="invalid")invalidPhotos++;
      else if(problem==="oversized")oversizedPhotos++;
    }
  }
  const stats=countBackupData(data.pets);
  stats.invalidPhotos=invalidPhotos;stats.oversizedPhotos=oversizedPhotos;
  if(data.pets.length&&!stats.pets)throw new Error("备份里的档案数据已损坏，已取消导入");
  return stats;
}
function snapshotPayload(){
  return {app:"pet-personal-snapshot",saved_at:nowIso(),pets:db.pets,emergency:db.emergency||{}};
}
function snapshotSave(json,meta){
  try{
    if(window.AndroidStorage&&window.AndroidStorage.saveSnapshot){
      const ok=window.AndroidStorage.saveSnapshot(json)!==false;
      if(ok&&meta&&window.AndroidStorage.saveSnapshotMeta)
        window.AndroidStorage.saveSnapshotMeta(JSON.stringify(meta));
      return ok;
    }
    localStorage.setItem("petPersonalPreImport",json);
    if(meta)localStorage.setItem("petPersonalPreImportMeta",JSON.stringify(meta));
    return true;
  }catch(e){return false;}
}
function snapshotMeta(){
  try{
    const raw=window.AndroidStorage&&window.AndroidStorage.loadSnapshotMeta
      ?window.AndroidStorage.loadSnapshotMeta()
      :localStorage.getItem("petPersonalPreImportMeta");
    if(raw)return JSON.parse(raw);
  }catch(e){}
  return null;
}
function hasSnapshot(){
  try{
    if(window.AndroidStorage&&window.AndroidStorage.hasSnapshot)
      return !!window.AndroidStorage.hasSnapshot();
    return !!localStorage.getItem("petPersonalPreImport");
  }catch(e){return false;}
}
function snapshotLoad(){
  try{
    if(window.AndroidStorage&&window.AndroidStorage.loadSnapshot)
      return window.AndroidStorage.loadSnapshot()||"";
    return localStorage.getItem("petPersonalPreImport")||"";
  }catch(e){return "";}
}
function renderPreImport(){
  const box=$("#preImportBox");if(!box)return;
  // 只读小元信息，不整份解析快照（里面含全部照片文本，启动/切页都会卡）
  const meta=snapshotMeta();
  if(meta&&Number.isFinite(Number(meta.pets))){
    box.hidden=false;
    $("#preImportText").textContent=`导入前快照：${fmt(meta.saved_at)} 保存的 ${meta.pets} 只宠物档案。导入导错了，可以回退到这份数据。`;
    return;
  }
  if(hasSnapshot()){
    box.hidden=false;
    $("#preImportText").textContent="有一份导入前快照。导入导错了，可以回退到这份数据。";
    return;
  }
  box.hidden=true;
}
async function rollbackPreImport(){
  let snap=null;
  try{const raw=snapshotLoad();if(raw)snap=JSON.parse(raw);}catch(e){}
  if(!snap||!Array.isArray(snap.pets)){toast("没有可回退的快照");renderPreImport();return;}
  if(!await showModal({title:"回退到导入前？",
    text:`将恢复 ${fmt(snap.saved_at)} 保存的 ${snap.pets.length} 只宠物档案，替换当前数据。\n当前数据会另存为快照，回退错了还能再换回来。`,
    okText:"确认回退",danger:true}))return;
  const currentJson=JSON.stringify(snapshotPayload());
  db.pets=sanitizePets(snap.pets);
  if(snap.emergency&&typeof snap.emergency==="object")db.emergency=snap.emergency;
  if(db._sync){db._sync.dirty=true;db._sync.conflictPending=true;db._sync.importedAt=nowIso();}
  snapshotSave(currentJson,{saved_at:nowIso(),pets:db.pets.length});
  saveDb();renderEmergency();renderPreImport();renderSync();showTab("pets");
  toast("已回退到导入前的数据");
}

// ===== 增量合并（1.3.32）=====
// 同一只宠物：先按编号匹配，再按同名+种类+出生日期匹配；匹配上不跳过，逐条合并记录。
// 记录按编号去重：新编号加入；同编号同内容跳过；同编号内容不同=冲突，保留本机并在预览/结果明示，禁止静默丢弃。
const MERGE_RECORD_KEYS=RECORD_KEYS;
function petDupKey(p){
  const name=String(p.name||"").trim();
  if(!name)return null; // 空姓名不参与重复判断，免得一堆未命名被误报重复
  return [name,p.species||"",p.birth_date||""].join("|");
}
// 关键身份字段：任一字段两边都填了且不同 = 实质冲突，绝不自动合并（1.3.35）
const IDENTITY_FIELDS=[["name","名字"],["species","种类"],["birth_date","出生日期"],["sex","性别"],["breed","品种"]];
function petIdentityConflicts(x,y){
  const out=[];
  for(const [k,label] of IDENTITY_FIELDS){
    const xv=String(x?.[k]||"").trim(),yv=String(y?.[k]||"").trim();
    if(xv&&yv&&xv!==yv)out.push({field:k,label,local:xv,incoming:yv});
  }
  return out;
}
function petIdentityConflict(x,y){return petIdentityConflicts(x,y).length>0;}
// 身份不确定清单：编号对不上但姓名/种类/生日像同一只，或编号相同但身份冲突。
// 这类绝不自动合并，必须用户逐只确认；不确认就作为独立档案保留，数据不丢、不误合并。
function analyzeIdentityUncertain(localPets,incomingPets){
  const out=[];
  (incomingPets||[]).forEach((inc,index)=>{
    const byId=(localPets||[]).find(p=>p.id===inc.id);
    if(byId&&petIdentityConflict(byId,inc)){out.push({index,inc,candidate:byId,conflicts:petIdentityConflicts(byId,inc),reason:"编号相同，但关键身份字段对不上，可能是两只不同的宠物撞号"});return;}
    if(byId)return; // 编号相同且身份不冲突，可自动合并
    const key=petDupKey(inc);
    if(!key)return;
    const cand=(localPets||[]).find(p=>petDupKey(p)===key);
    if(cand)out.push({index,inc,candidate:cand,conflicts:petIdentityConflicts(cand,inc),reason:"编号不同，但名字、种类、出生日期都相同，可能是同一只，也可能是同名的另一只"});
  });
  return out;
}
function mergeClone(v){return JSON.parse(JSON.stringify(v));}
function mergeSame(a,b){return JSON.stringify(a)===JSON.stringify(b);}
function mergeRecordList(localList,incomingList,label,stats,petName){
  const byId=new Map(localList.map(r=>[r.id,r]));
  for(const rec of incomingList||[]){
    const exist=byId.get(rec.id);
    if(!exist){localList.push(mergeClone(rec));byId.set(rec.id,localList[localList.length-1]);stats.addedRecords++;continue;}
    if(mergeSame(exist,rec)){stats.skippedRecords++;continue;}
    // 用药确认历史取并集（1.3.35）：两边确认记录都保留，按时间排序，不覆盖
    if(Array.isArray(exist.confirm_history)||Array.isArray(rec.confirm_history)){
      const seenH=new Set(),union=[];
      for(const h of [...(exist.confirm_history||[]),...(rec.confirm_history||[])]){
        const k=JSON.stringify(h);if(seenH.has(k))continue;seenH.add(k);union.push(mergeClone(h));
      }
      union.sort((a,b)=>String(a.at||"").localeCompare(String(b.at||"")));
      const addedH=union.length-(exist.confirm_history||[]).length;
      exist.confirm_history=union;
      if(union.length){const last=union[union.length-1];
        exist.last_confirmed_at=last.at;exist.last_confirmed_by=last.by||exist.last_confirmed_by||"";
        exist.last_confirmed_date=String(last.at||"").slice(0,10)||exist.last_confirmed_date;}
      const stripH=o=>{const c=mergeClone(o);delete c.confirm_history;delete c.last_confirmed_at;delete c.last_confirmed_by;delete c.last_confirmed_date;return c;};
      if(mergeSame(stripH(exist),stripH(rec))){stats.addedRecords+=Math.max(addedH,0);if(!addedH)stats.skippedRecords++;continue;}
    }
    // 疗程：主体冲突也继续合并子记录（症状/用药/复诊），新增子记录不能丢
    if(label==="illnesses"){
      for(const k of ["symptoms","meds","visits"]){
        if(!Array.isArray(exist[k]))exist[k]=[];
        mergeRecordList(exist[k],rec[k]||[],k,stats,petName);
      }
      const strip=o=>{const c=mergeClone(o);delete c.symptoms;delete c.meds;delete c.visits;return c;};
      if(mergeSame(strip(exist),strip(rec))){stats.skippedRecords++;continue;}
    }
    stats.conflicts.push(`${petName}的${label}记录（编号 ${rec.id}）两边内容不同，保留本机版`);
  }
}
function mergePetsIncremental(localPets,incomingPets,confirmedMatches){
  const pets=mergeClone(localPets||[]);
  const stats={addedPets:0,matchedPets:0,addedRecords:0,addedPhotos:0,skippedRecords:0,filledFields:0,conflicts:[],uncertainSeparated:0};
  const usedIds=new Set(pets.map(p=>p.id));
  let incIndex=-1;
  for(const incRaw of incomingPets||[]){
    incIndex++;
    const inc=mergeClone(incRaw);
    // 自动合并只认编号相同且身份不冲突；姓名/种类/生日相同必须用户确认（confirmedMatches）
    let local=null;
    const byId=pets.find(p=>p.id===inc.id);
    if(confirmedMatches&&confirmedMatches.has(incIndex)){
      const targetId=confirmedMatches.get(incIndex);
      if(targetId!==null)local=pets.find(p=>p.id===targetId)||null;
      else stats.uncertainSeparated++;
    }else if(byId&&!petIdentityConflict(byId,inc))local=byId;
    else if(byId||analyzeIdentityUncertain(pets,[inc]).length)stats.uncertainSeparated++;
    if(!local){
      // 新档案内部完全相同的照片只留一份，跳过的计数明示，不重复占空间
      if(Array.isArray(inc.photos)){
        const seenData=new Set();const before=inc.photos.length;
        inc.photos=inc.photos.filter(x=>{if(seenData.has(x.data_url))return false;seenData.add(x.data_url);return true;});
        stats.skippedRecords+=before-inc.photos.length;
      }
      if(usedIds.has(inc.id))inc.id=uid()+stats.addedPets;
      usedIds.add(inc.id);pets.push(inc);stats.addedPets++;
      stats.addedRecords+=countBackupData([inc]).records;
      stats.addedPhotos+=Array.isArray(inc.photos)?inc.photos.length:0;
      continue;
    }
    stats.matchedPets++;
    // 标量字段：本机空、备份有就补；两边都有且不同=冲突保留本机并明示
    for(const k of Object.keys(inc)){
      if(MERGE_RECORD_KEYS.includes(k)||k==="id"||k==="updated_at")continue;
      const lv=local[k],iv=inc[k];
      if(iv===undefined||iv===""||iv===null)continue;
      if(lv===undefined||lv===""||lv===null){local[k]=mergeClone(iv);stats.filledFields++;continue;}
      if(!mergeSame(lv,iv))stats.conflicts.push(`${local.name||"未命名"}的“${k}”两边不同，保留本机版`);
    }
    for(const k of MERGE_RECORD_KEYS){
      if(!Array.isArray(local[k]))local[k]=[];
      if(k==="photos"){
        const seenIds=new Set(local.photos.map(a=>a.id));
        const seenData=new Set(local.photos.map(a=>a.data_url));
        for(const a of inc.photos||[]){
          if(seenData.has(a.data_url)){stats.skippedRecords++;continue;}
          const copy=mergeClone(a);
          if(seenIds.has(copy.id))copy.id=uid()+stats.addedPhotos;
          seenIds.add(copy.id);seenData.add(copy.data_url);
          local.photos.push(copy);stats.addedPhotos++;
        }
        continue;
      }
      mergeRecordList(local[k],inc[k]||[],k,stats,local.name||"未命名");
    }
    if(inc.updated_at&&(!local.updated_at||inc.updated_at>local.updated_at))local.updated_at=inc.updated_at;
  }
  return {pets,stats};
}
function analyzeImportDuplicates(incoming){
  const localKeys=new Set(db.pets.map(petDupKey).filter(Boolean));
  const localIds=new Set(db.pets.map(p=>p.id));
  const seen=new Map();let internalDup=0;const overlap=[];
  for(const p of incoming){
    if(!p||typeof p!=="object")continue;
    const k=petDupKey(p);
    if(k){if(seen.has(k))internalDup++;else seen.set(k,p);}
    if(localIds.has(p.id)||(k&&localKeys.has(k)))overlap.push(String(p.name||"未命名"));
  }
  return {internalDup,overlap};
}
function renderBackupStatus(){
  const el=viewEl("backupStatus");if(!el)return;
  const last=db._backup&&db._backup.lastExportAt;
  if(!db.pets.length){el.textContent="还没有宠物档案。建档后记得定期导出备份：卸载应用会删掉本机全部数据。";return;}
  if(!last){el.textContent="⚠️ 还没导出过备份。卸载应用或换手机，本机档案会全部丢失，先导出一份存好。";return;}
  const days=Math.floor((Date.now()-new Date(last).getTime())/86400000);
  el.textContent=days>=30
    ?`⚠️ 上次点导出备份是 ${fmt(last)}，已经 ${days} 天。卸载或换手机前务必再导出一份新的。`
    :`上次点导出备份：${fmt(last)}。卸载应用会删掉本机数据，卸载前确认备份文件还在。`;
}
function initBackup(){
  $("#exportBtn").addEventListener("click",async()=>{
    const ok=await showModal({title:"导出未加密备份？",
      text:"普通备份文件没有加密，里面有全部档案、照片、主人电话和医疗记录，谁拿到文件谁能打开看。\n要发给别人或存网盘，建议改用下面“加密备份导出”设密码。只存自己电脑可以继续。",
      okText:"知道了，继续导出"});
    if(ok!==true)return;
    if(!db._backup)db._backup={};
    db._backup.lastExportAt=nowIso();saveDb(false);renderBackupStatus();
    const json=JSON.stringify(backupPayload());
    const name=`pet-backup-${todayStr()}.json`;
    if(window.AndroidBackup){window.AndroidBackup.exportBackup(json,name);return;}
    const a=document.createElement("a");
    a.href=URL.createObjectURL(new Blob([json],{type:"application/json"}));a.download=name;a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),4000);toast("备份已导出");
  });
  $("#importBtn").addEventListener("click",()=>$("#importFile").click());
  $("#preImportRollbackBtn").addEventListener("click",rollbackPreImport);
  $("#importFile").addEventListener("change",async e=>{
    const file=e.target.files[0];e.target.value="";if(!file)return;
    // 导入不设大小限制，和导出一致：照片多时备份再大也能导回来
    // 全程先校验、先预览、先快照；任何一步失败都不动本机数据
    const beforePets=db.pets,beforeEmergency=db.emergency;
    try{
      let rawText;
      try{rawText=await file.text();}
      catch(_){throw new Error("备份文件读不出来，已取消导入，本机数据没动");}
      let data;
      try{data=JSON.parse(rawText);}
      catch(_){throw new Error("备份文件已损坏（不是完整的备份文件），已取消导入，本机数据没动");}
      if(data&&data.app==="pet-personal-encrypted")data=await decryptBackupData(data);
      const stats=validateBackup(data);
      const incoming=sanitizePets(mergeClone(data.pets));
      // 身份不确定的逐只让用户确认：合并到本机那只，还是作为独立档案保留。不确认不自动合并。
      const uncertain=analyzeIdentityUncertain(db.pets,incoming);
      const confirmedMatches=new Map();
      for(const u of uncertain.slice(0,20)){
        const pick=await showChoiceModal({title:"这只宠物要合并吗？",
          text:`备份里的“${u.inc.name||"未命名"}”（${[u.inc.species,u.inc.birth_date].filter(Boolean).join(" · ")||"资料不全"}）和本机的“${u.candidate.name||"未命名"}”（${[u.candidate.species,u.candidate.birth_date].filter(Boolean).join(" · ")||"资料不全"}）：${u.reason}。${(u.conflicts&&u.conflicts.length)?"\n冲突字段："+u.conflicts.map(c=>`${c.label}（本机“${c.local}” / 备份“${c.incoming}”）`).join("；")+"。":""}\n合并错了会把两只的医疗档案混在一起。拿不准就选独立保留，原始档案都保留、数据不会丢，之后还能再处理。`,
          choices:[{label:`是同一只，合并到本机“${u.candidate.name||"未命名"}”`,value:"merge"},
                   {label:"不是同一只 / 拿不准，独立保留",value:"separate"}]});
        if(!pick)throw new Error("已取消导入，本机数据没动");
        confirmedMatches.set(u.index,pick==="merge"?u.candidate.id:null);
      }
      if(uncertain.length>20)toast(`还有 ${uncertain.length-20} 只身份不确定，已默认独立保留，不自动合并`,5200);
      // 合并预览：先在副本上试合并，数字给用户看清再选
      const preview=mergePetsIncremental(db.pets,incoming,confirmedMatches);
      const ps=preview.stats;
      const shownNames=stats.names.slice(0,10).join("、")+(stats.names.length>10?` 等 ${stats.names.length} 只`:"");
      const lines=[
        `备份时间：${data.exported_at?fmt(data.exported_at):"未标注"}`,
        `备份版本：${data.backup_version??"未标注"}${data.app_version?"（应用 "+data.app_version+" 导出）":""}`,
        `备份里：${stats.pets} 只宠物${shownNames?"（"+shownNames+"）":""} · 记录 ${stats.records} 条 · 照片 ${stats.photos} 张`,
        `本机现在：${db.pets.length} 只宠物。`,
        `合并导入预览：新增宠物 ${ps.addedPets} 只；同一只宠物 ${ps.matchedPets} 只会逐条合并，新增记录 ${ps.addedRecords} 条、新增照片 ${ps.addedPhotos} 张、补空字段 ${ps.filledFields} 项；完全相同的记录 ${ps.skippedRecords} 条不重复加。`,
      ];
      if(ps.conflicts.length)
        lines.push(`⚠️ 有 ${ps.conflicts.length} 处冲突（同一条记录两边改得不一样）：合并时保留本机版，不会悄悄丢——冲突明细：${ps.conflicts.slice(0,5).join("；")}${ps.conflicts.length>5?" 等":""}。想用备份版就选覆盖导入。`);
      if(stats.invalidPhotos)lines.push(`⚠️ 备份里有 ${stats.invalidPhotos} 张照片数据损坏，导入时会跳过这几张，其他档案照常。`);
      if(stats.oversizedPhotos)lines.push(`⚠️ 备份里有 ${stats.oversizedPhotos} 张照片超过单张上限（约 3MB 文本），导入会原样保留、不删除，但照片多时软件可能变慢。点合并/覆盖导入就是确认保留这几张；不想保留就取消导入，先在原设备处理。`);
      let brokenLinks=0;
      for(const pet of incoming)for(const ph of pet.photos||[]){
        const link=photoLink(pet,ph);
        if(link&&/已删除$/.test(link.label))brokenLinks++;
      }
      if(brokenLinks)lines.push(`⚠️ 备份里有 ${brokenLinks} 张照片关联的就诊/疗程/手术记录已不存在，照片本身会保留，关联会标“已删除”。`);
      const dup=analyzeImportDuplicates(data.pets);
      if(dup.internalDup)lines.push(`⚠️ 备份内部有 ${dup.internalDup} 只疑似重复档案（同名、同种类、同出生日期），不会自动并到同一只，会各自独立保留。`);
      if(ps.uncertainSeparated)lines.push(`⚠️ 有 ${ps.uncertainSeparated} 只身份不确定且未确认合并，已按独立档案保留，不会把医疗档案混到别的宠物身上。`);
      if(!stats.pets)lines.push("⚠️ 这份备份是空的（0 只宠物），覆盖导入会清空本机全部档案！合并导入则不动本机。");
      lines.push("导入前会自动保留当前数据快照，导错了可在备份页回退。");
      if(db._sync&&db._sync.token)lines.push("你已开启换手机备份：导入后下次备份会先让你选保留这台手机还是备份里的，不会直接覆盖。");
      const mode=await showChoiceModal({title:"导入恢复？",text:lines.join("\n"),
        choices:[{label:"合并导入（两边新增都保留）",value:"merge"},
                 {label:"覆盖导入（用备份替换本机全部）",value:"overwrite"}]});
      if(!mode)return;
      if(!snapshotSave(JSON.stringify(snapshotPayload()),{saved_at:nowIso(),pets:db.pets.length})){
        toast("导入前快照保存失败，已取消导入。检查手机存储空间后重试");return;
      }
      try{
        if(mode==="merge"){
          const merged=mergePetsIncremental(db.pets,incoming,confirmedMatches);
          db.pets=sanitizePets(merged.pets);
          // 紧急联系：只补空，不覆盖本机已填的
          if(data.emergency&&typeof data.emergency==="object"){
            db.emergency=db.emergency||{};
            for(const k of Object.keys(data.emergency))
              if(!db.emergency[k]&&data.emergency[k])db.emergency[k]=data.emergency[k];
          }
          if(db._sync){db._sync.dirty=true;db._sync.conflictPending=true;db._sync.importedAt=nowIso();}
          saveDb();if(!flushSave())throw new Error("save-failed");
          remindersCache=null;renderEmergency();renderPreImport();renderSync();showTab("pets");
          const ms=merged.stats;
          toast(`合并完成：新增宠物 ${ms.addedPets} 只、记录 ${ms.addedRecords} 条、照片 ${ms.addedPhotos} 张${ms.conflicts.length?"；冲突 "+ms.conflicts.length+" 处保留本机版":""}。导错了可在备份页回退`,6200);
          return;
        }
        db.pets=incoming;
        if(data.emergency&&typeof data.emergency==="object")db.emergency=data.emergency;
        if(db._sync){db._sync.dirty=true;db._sync.conflictPending=true;db._sync.importedAt=nowIso();}
        saveDb();if(!flushSave())throw new Error("save-failed");
        remindersCache=null;renderEmergency();renderPreImport();renderSync();showTab("pets");
        toast(db._sync&&db._sync.token?"导入完成。下次备份会先让你选保留哪一份":"导入完成，导错了可在备份页回退");
      }catch(inner){
        // 恢复失败不破坏原数据：内存里换回导入前那份
        db.pets=beforePets;db.emergency=beforeEmergency;remindersCache=null;
        saveDb(false);
        throw new Error("导入没成功，已恢复导入前的数据，本机档案没丢");
      }
    }catch(err){toast(err.message||"导入失败，文件不对，本机数据没动",5200);}
  });
}

// ===== 系统通知（到期提醒，可选开启） =====
function notifyCfg(){
  if(!db._notify||typeof db._notify!=="object")db._notify={enabled:false,advanceDays:0};
  if(!db._photo||typeof db._photo!=="object")db._photo={saveToAlbum:true}; // 默认同时存相册：队长问过为什么相册找不到，默认开免得再找不到
  return db._notify;
}
function buildNotifySchedule(){
  const adv=Math.max(0,Number(notifyCfg().advanceDays)||0);
  return collectReminders().slice(0,60).map(r=>{
    const at=new Date(addDays(r.next_date,-adv)+"T09:00:00").getTime();
    const n=daysUntil(r.next_date);
    const when=n===null?fmtDate(r.next_date):n<0?`已过期 ${-n} 天`:n===0?"就是今天":`${fmtDate(r.next_date)} 到期`;
    return {id:[r.pet.id,r.key,r.courseId||"",r.recId||"",r.next_date].join("|"),
      title:`${r.pet.name} · ${r.kind}`,text:`${r.name}（${when}）`,at};
  });
}
let notifyWasEnabled=false, notifyHash="", notifyTimer=null;
function scheduleNotifications(immediate){
  if(!window.AndroidNotify)return;
  const cfg=notifyCfg();
  if(!cfg.enabled){
    clearTimeout(notifyTimer);
    if(notifyWasEnabled){try{window.AndroidNotify.cancelAll();}catch(e){}}
    notifyWasEnabled=false;notifyHash="";return;
  }
  notifyWasEnabled=true;
  if(window.AndroidNotify.status()!=="granted")return;
  // 排期没变就别反复取消重设闹钟；默认延后到空闲时再排，不堵启动和保存
  const run=()=>{
    const json=JSON.stringify(buildNotifySchedule());
    if(json===notifyHash)return;
    notifyHash=json;
    try{window.AndroidNotify.schedule(json);}catch(e){notifyHash="";}
  };
  clearTimeout(notifyTimer);
  if(immediate)run();else notifyTimer=setTimeout(run,800);
}
function renderNotify(){
  // 提醒页和总设置页是同一套开关，两边一起刷新
  const cfg=notifyCfg();
  const pairs=[["notifyEnabled","notifyAdvance","notifyStatus"],["setNotifyEnabled","setNotifyAdvance","setNotifyStatus"]]
    .map(([b,a,s])=>[viewEl(b),viewEl(a),viewEl(s)]).filter(([b])=>b);
  if(!pairs.length)return;
  let text;
  if(!window.AndroidNotify){
    text="当前环境不支持系统通知，提醒只在打开应用时显示。";
    for(const [box,adv,status] of pairs){box.checked=!!cfg.enabled;box.disabled=true;if(adv)adv.disabled=true;if(status)status.textContent=text;}
    return;
  }
  const perm=window.AndroidNotify.status();
  if(cfg.enabled&&perm==="granted"){
    const n=Math.min(60,collectReminders().length);
    text=`已开启：${Number(cfg.advanceDays)>0?"提前 "+cfg.advanceDays+" 天":"到期当天"}上午发通知，共排了 ${n} 项。不承诺准时，省电模式可能延迟。`;
  }else if(cfg.enabled){
    text="开关开着，但通知权限没给，系统通知发不出来。到手机设置里给「宠物档案」打开通知。应用内提醒不受影响。";
  }else{
    text="未开启：提醒只在打开应用时显示。开启时才会申请通知权限。";
  }
  for(const [box,adv,status] of pairs){
    box.checked=!!cfg.enabled;box.disabled=false;
    if(adv){adv.disabled=false;if(document.activeElement!==adv)adv.value=String(cfg.advanceDays||0);}
    if(status)status.textContent=text;
  }
}
function onNotifyToggle(e){
  if(e.target.checked){
    if(!window.AndroidNotify){e.target.checked=false;toast("当前环境不支持系统通知");return;}
    // 只在用户主动开启时申请权限；拒绝后不反复弹，保持应用内提醒
    window.AndroidNotify.requestPermission();
  }else{
    notifyCfg().enabled=false;saveDb(false);scheduleNotifications();renderNotify();
    toast("系统通知已关，提醒只在应用内显示");
  }
}
function onNotifyAdvance(e){
  notifyCfg().advanceDays=Number(e.target.value)||0;
  saveDb(false);scheduleNotifications();renderNotify();
}
window.__onNotifyPermission=function(granted){
  const cfg=notifyCfg();
  cfg.enabled=!!granted;
  saveDb(false);
  if(granted){scheduleNotifications(true);toast("系统通知已开启");}
  else toast("没开通知权限，继续用应用内提醒");
  renderNotify();
};
function initNotify(){
  $("#notifyEnabled").addEventListener("change",onNotifyToggle);
  $("#notifyAdvance").addEventListener("change",onNotifyAdvance);
  scheduleNotifications();
}

// ===== 总设置（1.3.31 加入）：汇总现有开关，全部复用原数据，不另存一份 =====
function renderSettingsLocation(){
  const st=viewEl("setLocationStatus"),btn=viewEl("setLocationBtn");
  if(!st||!btn)return;
  const state=window.AndroidCamera?.locationPermissionState?window.AndroidCamera.locationPermissionState():"";
  if(state==="granted"){st.textContent="定位水印已开启 ✓ 拍照水印带省、市、区、镇、村。";btn.textContent="定位水印已开启 ✓";btn.disabled=true;}
  else if(state==="blocked"){st.textContent="定位权限被拒绝且系统不再弹窗。点下面去设置，把位置改成精确。不开也能拍，只是不带地点。";btn.textContent="去设置开启精确定位";btn.disabled=false;}
  else if(state==="declined"){st.textContent="你之前选过拍照不带地点，所以拍照时不再问。想带地点点下面开启。";btn.textContent="开启定位水印（水印带省、市、区、镇、村）";btn.disabled=false;}
  else if(state==="ask"){st.textContent="定位水印还没开启。开启后拍照水印带省、市、区、镇、村，系统弹窗里选“精确”。";btn.textContent="开启定位水印（水印带省、市、区、镇、村）";btn.disabled=false;}
  else{st.textContent="定位功能要在应用里用，拍照时再确认。";btn.textContent="开启定位水印（水印带省、市、区、镇、村）";btn.disabled=false;}
}
function renderSettingsFood(){
  const box=viewEl("setFoodList");if(!box)return;
  if(!db.pets.length){box.innerHTML=`<p class="hint">还没有宠物档案，建档后这里能按只开关自动扣减。</p>`;return;}
  box.innerHTML=db.pets.map(p=>{
    const fr=foodState(p);
    const sub=fr&&fr.daily?`每天 ${fr.daily} 克 · 当前约剩 ${fmtKg(fr.currentKg)} 公斤${fr.daysLeft!==null?" · 还能吃 "+fr.daysLeft+" 天":""}`
      :fr?`当前约剩 ${fmtKg(fr.currentKg)} 公斤 · 还没填每天克数`
      :"还没填粮库存，去档案日常页填每天克数和剩余公斤";
    return `<div class="set-pet-row"><span class="sp-main"><b>${esc(p.name)} · 自动扣减</b><small>${esc(sub)}</small></span><input type="checkbox" data-set-food="${p.id}" ${foodAuto(p)?"checked":""} aria-label="${esc(p.name)}粮库存自动扣减"></div>`;
  }).join("");
  box.querySelectorAll("[data-set-food]").forEach(el=>el.addEventListener("change",()=>{
    const p=findPet(Number(el.dataset.setFood));if(!p)return;
    // 和日常页保存同一套结清逻辑：切换先按旧状态结清到今天，关则冻结、开则从今天扣
    const oldState=foodState(p);
    if(oldState){p.food_stock_kg=String(oldState.currentKg);p.food_stock_date=todayStr();}
    p.food_auto_deduct=el.checked;
    p.updated_at=nowIso();saveDb();renderSettingsFood();
    toast(el.checked?`${p.name}的粮库存会按天自动扣减`:`${p.name}的自动扣减已关，库存冻结在当前剩余`);
  }));
}
function renderSettings(){
  if(!viewEl("settingsView"))return;
  syncAlbumSwitches();
  renderSettingsLocation();
  renderNotify();
  renderSettingsFood();
  // 主人信息：优先显示已填的那只，没有就用紧急联系人兜底显示
  const withOwner=db.pets.find(p=>p.owner_name||p.owner_phone);
  const setIfIdle=(id,v)=>{const el=viewEl(id);if(el&&document.activeElement!==el)el.value=v||"";};
  setIfIdle("setOwnerName",withOwner?.owner_name||db.emergency?.name||"");
  setIfIdle("setOwnerPhone",withOwner?.owner_phone||db.emergency?.phone||"");
  renderEmergency();
  const bs=viewEl("setBackupStatus");
  if(bs){
    const last=db._backup&&db._backup.lastExportAt;
    if(!db.pets.length)bs.textContent="还没有宠物档案。建档后记得定期导出备份：卸载应用会删掉本机全部数据。";
    else if(!last)bs.textContent="⚠️ 还没导出过备份。卸载应用或换手机，本机档案会全部丢失，先导出一份存好。";
    else{
      const days=Math.floor((Date.now()-new Date(last).getTime())/86400000);
      bs.textContent=days>=30?`⚠️ 上次导出备份是 ${fmt(last)}，已经 ${days} 天。卸载或换手机前务必再导出一份新的。`
        :`上次导出备份：${fmt(last)}。卸载应用会删掉本机数据，卸载前确认备份文件还在。`;
    }
  }
  const ss=viewEl("setSyncStatus");
  if(ss){
    const c=db._sync||{};
    ss.textContent=c.token?`换手机备份已开启${c.auto?"（自动备份开着）":"（自动备份关着）"}${c.lastSync?" · 上次备份 "+fmt(c.lastSync):""}。账号和开关在备份页高级选项里。`
      :"换手机备份未开启，数据只在这台手机上。不用注册，导出备份文件就够了。";
  }
  const ab=viewEl("setAboutText");
  if(ab){
    const photos=db.pets.reduce((n,p)=>n+(p.photos||[]).length,0);
    ab.textContent=`宠物档案 ${APP_VERSION} · 一宠一档 · 本地优先 · 现在有 ${db.pets.length} 只宠物、${photos} 张照片`;
  }
}
function initSettings(){
  bindAlbumSwitch("saveAlbumSettings");
  viewEl("setLocationBtn").addEventListener("click",async()=>{
    if(!window.AndroidCamera){toast("定位功能要在应用里用");return;}
    if(window.AndroidCamera.locationPermissionState?.()==="blocked"){
      const go=await showModal({title:"定位权限没开",text:"之前拒绝了定位权限，系统不再弹窗。点“去设置”，在权限里把位置改成精确，回来拍照就能带镇村地点。不开也能拍，只是不带地点。",okText:"去设置"});
      if(go)window.AndroidCamera.openAppSettings?.();
      return;
    }
    window.AndroidCamera.requestLocation();
  });
  viewEl("setNotifyEnabled").addEventListener("change",onNotifyToggle);
  viewEl("setNotifyAdvance").addEventListener("change",onNotifyAdvance);
  viewEl("setOwnerSaveBtn").addEventListener("click",async()=>{
    const name=viewEl("setOwnerName").value.trim(),phone=viewEl("setOwnerPhone").value.trim();
    if(!db.pets.length){toast("还没有宠物档案，先建档再填主人信息");return;}
    const differ=db.pets.filter(p=>(p.owner_name||p.owner_phone)&&((p.owner_name||"")!==name||(p.owner_phone||"")!==phone));
    if(differ.length){
      const ok=await showModal({title:"覆盖主人信息？",text:`${differ.map(p=>p.name).join("、")}现在填的主人信息和这里不一样，保存会全部改成这里填的。`,okText:"全部改成这个"});
      if(ok!==true)return;
    }
    for(const p of db.pets){p.owner_name=name;p.owner_phone=phone;p.updated_at=nowIso();}
    saveDb();toast(`主人信息已保存到 ${db.pets.length} 只宠物档案`);
  });
  viewEl("setEmgSaveBtn").addEventListener("click",()=>{
    db.emergency={vet:viewEl("setEmgVet").value.trim(),vet_phone:viewEl("setEmgVetPhone").value.trim(),
      name:viewEl("setEmgName").value.trim(),phone:viewEl("setEmgPhone").value.trim()};
    saveDb();renderEmergency();toast("紧急联系已保存");
  });
  viewEl("setGoBackupBtn").addEventListener("click",()=>showTab("sync"));
  renderSettings();
}
window.__openTab=function(name){if(TITLES[name])showTab(name);};

window.__onBackupResult=function(ok,msg){toast(msg||(ok?"备份已导出":"导出失败"));};

loadDb();loadPets();initNav();
// 非必要初始化延后到首屏画完后的空闲时间，冷启动不一口气跑完同步/拍照/备份/通知排期
const idleInit=window.requestIdleCallback
  ?cb=>requestIdleCallback(cb,{timeout:1500})
  :cb=>setTimeout(cb,300);
idleInit(()=>{scheduleNotifications();const c=syncCfg();if(c.auto&&c.token)setTimeout(()=>syncNow().catch(()=>{}),2500);});
if(recoveredFromBackup)toast("本机数据损坏，已从上一份自动备份恢复");
if(lastSanitizeReport.oversizedPhotos)toast(`本机有 ${lastSanitizeReport.oversizedPhotos} 张照片超过单张上限，已原样保留没删。照片多时可能变慢，建议导出备份后处理`,6200);
else if(lastSanitizeReport.invalidPhotos)toast(`本机有 ${lastSanitizeReport.invalidPhotos} 张照片数据损坏无法显示，其他档案没动`,5200);
