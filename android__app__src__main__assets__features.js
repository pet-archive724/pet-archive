"use strict";
/* 1.3.22 本地功能全推：日常生活 / 卡片 / 本地智能 / 数据管理补齐。
   全部在本机算，不接付费接口、不动服务器、不做诊断。
   家庭共享、云端升级、商业化不在这里（要动服务器或花钱）。 */
function fxEnsure(p){ensureArrays(p);return p;}
function fxIsMemorial(p){return !!(p&&(p.is_memorial||p.deceased_date));}
function fxNum(v){const n=Number(v);return Number.isFinite(n)?n:0;}
/* 用品库存随时间自动扣减（1.3.36）：和主粮同一套——基准数量+基准日期，
   每天用量填了就按流逝天数扣，打开/跨天自动算，不靠手动改。
   旧用品没基准日期：从今天起算，不倒扣以前的（不知道从哪天开始用，不编）。 */
function fxSupplyState(r){
  const base=fxNum(r.stock),daily=fxNum(r.daily_use);
  const baseDate=/^\d{4}-\d{2}-\d{2}$/.test(r.stock_date||"")?r.stock_date:todayStr();
  const elapsed=daily>0?Math.max(0,-(daysUntil(baseDate)??0)):0;
  const current=Math.max(0,Math.round((base-elapsed*daily)*100)/100);
  const days=daily>0?Math.floor(current/daily):null;
  return {base,baseDate,daily,elapsed,current,days,runout:days!==null?addDays(todayStr(),days):""};
}
function fxSupplyRestock(r,added){
  const st=fxSupplyState(r);
  r.stock=String(Math.round((st.current+Number(added))*100)/100);
  r.stock_date=todayStr();
  return fxNum(r.stock);
}

function fxExport(content,name,mime){
  if(window.AndroidBackup&&window.AndroidBackup.exportFile){window.AndroidBackup.exportFile(content,name,mime);return;}
  if(window.AndroidBackup){window.AndroidBackup.exportBackup(content,name);return;}
  const a=document.createElement("a");
  a.href=URL.createObjectURL(new Blob([content],{type:mime}));a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),4000);toast("已导出");
}
function fxCardHtml(title,body){
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font-family:system-ui,"PingFang SC","Microsoft YaHei",sans-serif;color:#3a2a10;background:#fff8e8;max-width:640px;margin:0 auto;padding:22px 16px 48px;line-height:1.65}
.card{background:#fff;border:2px solid #f0cf8a;border-radius:22px;padding:22px;box-shadow:0 10px 30px rgba(205,130,20,.15)}
h1{font-size:26px;margin:0 0 4px}h2{font-size:17px;margin:20px 0 6px;color:#92580a}
.sub{color:#97835f;font-size:13px}.big{font-size:19px;font-weight:800}
img.cover{width:100%;max-height:340px;object-fit:cover;border-radius:16px}
table{width:100%;border-collapse:collapse;font-size:14.5px}td{border-bottom:1px solid #f3e3bd;padding:7px 4px;vertical-align:top}
td:first-child{width:34%;color:#92580a;font-weight:700}.alert{background:#fdecec;color:#c0392b;font-weight:700;padding:10px 14px;border-radius:12px}
.qr{display:grid;place-items:center;margin:14px 0}.qr svg{width:210px;height:210px;background:#fff}
@media print{body{background:#fff;padding:0}.card{box-shadow:none}}</style></head><body>
<div class="card">${body}<p class="sub">由宠物档案应用在本机生成 · ${esc(fmt(nowIso()))} · 内容为饲主自行记录</p></div></body></html>`;
}
function fxRows(pairs){
  const rows=pairs.filter(([,v])=>v!==undefined&&v!==null&&String(v)!=="")
    .map(([k,v])=>`<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join("");
  return rows?`<table>${rows}</table>`:`<p class="sub">暂无记录</p>`;
}
function fxCover(p){
  const ph=(p.photos||[]).filter(a=>a.data_url);
  return ph.length?ph[ph.length-1]:null;
}
function fxOwner(p){
  const e=db.emergency||{};
  return {name:p.owner_name||e.name||"",phone:p.owner_phone||e.phone||""};
}

/* ---------- 日常生活记录 / 用品库存 / 购买记录 ---------- */
const FX_DAILY_KINDS=["喂食","饮水","排便","运动","成长事件","其他"];
const FX_DAILY_ICON={"喂食":"🍚","饮水":"💧","排便":"💩","运动":"🐾","成长事件":"🌱","其他":"📌"};
function fxDailyMeta(r){
  return [fmtDate(r.date),r.value?r.value+(r.unit||""):"",r.note].filter(Boolean).join(" · ");
}
function fxRenderDailyExtra(){
  if(!currentPet)return;fxEnsure(currentPet);
  const logBox=viewEl("fxDailyList");
  if(logBox){
    const list=currentPet.daily_logs.slice().sort((a,b)=>String(b.date).localeCompare(String(a.date))).slice(0,60);
    logBox.innerHTML=list.length?list.map(r=>recHtml({id:r.id,note:""},
      `${FX_DAILY_ICON[r.kind]||"📌"} ${r.kind}`,fxDailyMeta(r),"data-del-fxdaily")).join("")
      :`<p class="hint">暂无日常记录。喂食、饮水、排便、运动随手记一条。</p>`;
    bindDelete("data-del-fxdaily","daily_logs",fxRenderDailyExtra,"日常记录");
  }
  const supBox=viewEl("fxSupplyList");
  if(supBox){
    const list=currentPet.supplies.slice();
    supBox.innerHTML=list.length?list.map(r=>{
      const st=fxSupplyState(r),stock=st.current,low=fxNum(r.low_threshold),days=st.days;
      const warn=(low>0&&stock<=low)||(days!==null&&days<=7);
      return recHtml({id:r.id,next_date:"",note:r.note},
        `${warn?"⚠️ ":""}${r.name}`,
        `剩 ${stock} ${r.unit||""}${st.daily>0?" · 每天用 "+st.daily+"，自动扣减":""}${low>0?" · 低于 "+low+" 提醒":""}${days!==null?" · 约还能用 "+days+" 天（"+fmtDate(st.runout)+" 用完）":""}`,
        "data-del-fxsupply");
    }).join(""):`<p class="hint">暂无用品库存。猫砂、药品、零食都能记，剩得少会进提醒页。</p>`;
    bindDelete("data-del-fxsupply","supplies",fxRenderDailyExtra,"用品");
    $$("[data-fx-restock]").forEach(b=>b.remove());
    // 每条用品加补货按钮
    supBox.querySelectorAll(".rec").forEach((el,i)=>{
      const r=list[i];if(!r)return;
      const btn=document.createElement("button");btn.type="button";btn.textContent="补货";
      btn.addEventListener("click",async()=>{
        const v=await showModal({title:"补货："+r.name,text:`当前剩 ${fxSupplyState(r).current} ${r.unit||""}。填这次补了多少，会叠加。`,
          input:true,inputType:"number",label:"补货数量",okText:"叠加保存"});
        if(v===null)return;
        if(!(Number(v)>0)){toast("补货数量要大于 0");return;}
        fxSupplyRestock(r,v);
        currentPet.purchases.push({id:uid(),date:todayStr(),name:r.name,amount:v,cost:"",note:"补货"});
        currentPet.updated_at=nowIso();saveDb();fxRenderDailyExtra();
        toast(`已补货，${r.name} 现有 ${r.stock} ${r.unit||""}`);
      });
      el.appendChild(btn);
    });
  }
  const buyBox=viewEl("fxPurchaseList");
  if(buyBox){
    const list=currentPet.purchases.slice().sort((a,b)=>String(b.date).localeCompare(String(a.date))).slice(0,60);
    const total=list.reduce((s,r)=>s+fxNum(r.cost),0);
    buyBox.innerHTML=(list.length?`<p class="hint">用品购买共 ${list.length} 笔，花费累计 ${Math.round(total*100)/100} 元。</p>`:"")
      +(list.length?list.map(r=>recHtml({id:r.id,note:r.note},r.name,
        [fmtDate(r.date),r.amount?"数量 "+r.amount:"",r.cost?"花费 "+r.cost+" 元":""].filter(Boolean).join(" · "),
        "data-del-fxbuy")).join(""):`<p class="hint">暂无购买记录。</p>`);
    bindDelete("data-del-fxbuy","purchases",fxRenderDailyExtra,"购买记录");
  }
  const habit=viewEl("fxHabitForm");
  if(habit&&document.activeElement&&!habit.contains(document.activeElement)){
    for(const k of ["diet_habit","height_cm","body_length_cm"]){
      const el=habit.elements.namedItem(k);if(el)el.value=currentPet[k]??"";
    }
  }
}
function fxInjectDaily(){
  const panel=document.querySelector('[data-panel="daily"]');
  if(!panel||viewEl("fxDailyForm"))return;
  const div=document.createElement("div");
  div.innerHTML=`
  <h2 style="margin-top:28px">🍚 日常记录（喂食 / 饮水 / 排便 / 运动）</h2>
  <form id="fxDailyForm" class="grid">
    <label>项目<select name="kind">${FX_DAILY_KINDS.map(k=>`<option>${k}</option>`).join("")}</select></label>
    <label>日期<input name="date" type="date"></label>
    <label>数量 / 情况<input name="value" placeholder="如 60（克）/ 200（毫升）/ 正常 / 30（分钟）"></label>
    <label>单位<input name="unit" placeholder="克 / 毫升 / 分钟，可空"></label>
    <label>备注<input name="note" placeholder="如 吃得香、拉稀、遛弯"></label>
    <button class="primary" type="submit">添加日常记录</button>
  </form>
  <div id="fxDailyList" class="rec-list"></div>
  <h2 style="margin-top:28px">🧺 用品库存与补货提醒</h2>
  <form id="fxSupplyForm" class="grid">
    <label>用品名<input name="name" placeholder="如 猫砂 / 驱虫药 / 零食" required></label>
    <label>现有数量<input name="stock" type="number" min="0" step="0.01" placeholder="如 2"></label>
    <label>单位<input name="unit" placeholder="袋 / 盒 / 公斤"></label>
    <label>低于多少提醒<input name="low_threshold" type="number" min="0" step="0.01" placeholder="如 1"></label>
    <label>每天大约用多少<input name="daily_use" type="number" min="0" step="0.01" placeholder="填了会按天自动扣减"></label>
    <label>备注<input name="note"></label>
    <button class="primary" type="submit">添加用品</button>
  </form>
  <div id="fxSupplyList" class="rec-list"></div>
  <h2 style="margin-top:28px">🛒 用品购买记录</h2>
  <form id="fxPurchaseForm" class="grid">
    <label>买了什么<input name="name" placeholder="如 猫粮 / 猫砂" required></label>
    <label>日期<input name="date" type="date"></label>
    <label>数量<input name="amount" placeholder="如 2袋 / 5公斤"></label>
    <label>花费（元）<input name="cost" type="number" min="0" step="0.01"></label>
    <label>备注<input name="note"></label>
    <button class="primary" type="submit">添加购买记录</button>
  </form>
  <div id="fxPurchaseList" class="rec-list"></div>
  <h2 style="margin-top:28px">🥣 饮食习惯与体型</h2>
  <form id="fxHabitForm" class="grid">
    <label>饮食习惯<input name="diet_habit" placeholder="如 早晚各一顿、不吃鱼味"></label>
    <label>身高（厘米）<input name="height_cm" type="number" min="0" step="0.1"></label>
    <label>体长（厘米）<input name="body_length_cm" type="number" min="0" step="0.1"></label>
    <button class="primary" type="submit">保存习惯与体型</button>
  </form>`;
  panel.appendChild(div);
  viewEl("fxDailyForm").addEventListener("submit",e=>{
    e.preventDefault();if(!currentPet)return;
    const d=formObj(e.currentTarget);
    fxEnsure(currentPet).daily_logs.push({id:uid(),kind:d.kind,date:d.date||todayStr(),
      value:(d.value||"").trim(),unit:(d.unit||"").trim(),note:d.note||""});
    currentPet.updated_at=nowIso();saveDb();e.currentTarget.reset();fxRenderDailyExtra();
    toast("日常记录已添加");
  });
  viewEl("fxSupplyForm").addEventListener("submit",e=>{
    e.preventDefault();if(!currentPet)return;
    const d=formObj(e.currentTarget);
    if(!d.name.trim()){toast("用品名不能为空");return;}
    fxEnsure(currentPet).supplies.push({id:uid(),name:d.name.trim(),stock:d.stock||"0",stock_date:todayStr(),unit:(d.unit||"").trim(),
      low_threshold:d.low_threshold||"",daily_use:d.daily_use||"",note:d.note||""});
    currentPet.updated_at=nowIso();saveDb();e.currentTarget.reset();fxRenderDailyExtra();
    toast("用品已添加，剩得少会进提醒页");
  });
  viewEl("fxPurchaseForm").addEventListener("submit",e=>{
    e.preventDefault();if(!currentPet)return;
    const d=formObj(e.currentTarget);
    if(!d.name.trim()){toast("买了什么不能为空");return;}
    if(d.cost!==""&&!(Number(d.cost)>=0)){toast("花费不能是负数");return;}
    fxEnsure(currentPet).purchases.push({id:uid(),name:d.name.trim(),date:d.date||todayStr(),
      amount:(d.amount||"").trim(),cost:d.cost||"",note:d.note||""});
    currentPet.updated_at=nowIso();saveDb();e.currentTarget.reset();fxRenderDailyExtra();
    toast("购买记录已添加");
  });
  viewEl("fxHabitForm").addEventListener("submit",e=>{
    e.preventDefault();if(!currentPet)return;
    const d=formObj(e.currentTarget);
    currentPet.diet_habit=d.diet_habit||"";currentPet.height_cm=d.height_cm||"";
    currentPet.body_length_cm=d.body_length_cm||"";
    currentPet.updated_at=nowIso();saveDb();toast("饮食习惯与体型已保存");
  });
}

/* ---------- 二维码本地生成（字节模式、纠错等级中、版本1-10、固定掩码0） ----------
   不联网、不调第三方。1.3.32 起禁止静默截断：超容量明确返回 null，
   身份卡改显提示并在卡面完整显示信息，中文和联系方式不丢半截。 */
const FX_QR_TABLE=[null,
  {total:26,ec:10,blocks:1,align:[]},
  {total:44,ec:16,blocks:1,align:[6,18]},
  {total:70,ec:26,blocks:1,align:[6,22]},
  {total:100,ec:18,blocks:2,align:[6,26]},
  {total:134,ec:24,blocks:2,align:[6,30]},
  {total:172,ec:16,blocks:4,align:[6,34]},
  {total:196,ec:18,blocks:4,align:[6,22,38]},
  {total:242,ec:22,blocks:4,align:[6,24,42]},
  {total:292,ec:22,blocks:5,align:[6,26,46]},
  {total:346,ec:26,blocks:5,align:[6,28,50]}];
const FX_QR_MAX_BYTES=(()=>{const t=FX_QR_TABLE[10];return t.total-t.ec*t.blocks-3;})(); // 版本10字节模式(16位长度)上限213
function fxQrCapacity(text){return new TextEncoder().encode(text).length<=FX_QR_MAX_BYTES;}
const FX_GF_EXP=new Array(512),FX_GF_LOG=new Array(256);
(function(){let x=1;for(let i=0;i<255;i++){FX_GF_EXP[i]=x;FX_GF_LOG[x]=i;x<<=1;if(x&0x100)x^=0x11d;}for(let i=255;i<512;i++)FX_GF_EXP[i]=FX_GF_EXP[i-255];})();
function fxGfMul(a,b){return a&&b?FX_GF_EXP[FX_GF_LOG[a]+FX_GF_LOG[b]]:0;}
function fxRsDivisor(degree){
  let result=new Array(degree).fill(0);result[degree-1]=1;
  let root=1;
  for(let i=0;i<degree;i++){
    for(let j=0;j<result.length;j++){
      result[j]=fxGfMul(result[j],root);
      if(j+1<result.length)result[j]^=result[j+1];
    }
    root=fxGfMul(root,2);
  }
  return result;
}
function fxRsRemainder(data,divisor){
  const result=new Array(divisor.length).fill(0);
  for(const b of data){
    const factor=b^result.shift();result.push(0);
    divisor.forEach((coef,i)=>{result[i]^=fxGfMul(coef,factor);});
  }
  return result;
}
function fxQrMatrix(text){
  const bytes=[...new TextEncoder().encode(text)];
  let version=0,dataCw=0;
  for(let v=1;v<=10;v++){
    const t=FX_QR_TABLE[v];const dc=t.total-t.ec*t.blocks;
    const headerBytes=v>=10?3:2; // 模式4位+长度8位(v<10)/16位(v>=10)
    if(bytes.length+headerBytes<=dc){version=v;dataCw=dc;break;}
  }
  if(!version)return null; // 超容量不截断，调用方明示
  const t=FX_QR_TABLE[version];
  const bits=[];
  const push=(val,len)=>{for(let i=len-1;i>=0;i--)bits.push((val>>>i)&1);};
  push(4,4);push(bytes.length,version>=10?16:8);bytes.forEach(b=>push(b,8));
  const cap=dataCw*8;
  push(0,Math.min(4,cap-bits.length));
  while(bits.length%8)bits.push(0);
  for(let pad=0xec;bits.length<cap;pad^=0xec^0x11)push(pad,8);
  const data=[];for(let i=0;i<bits.length;i+=8){let b=0;for(let j=0;j<8;j++)b=(b<<1)|bits[i+j];data.push(b);}
  // 分块（含长短块）算纠错再交织
  const shortLen=Math.floor(t.total/t.blocks),longBlocks=t.total%t.blocks;
  const blocks=[],divisor=fxRsDivisor(t.ec);let offset=0;
  for(let i=0;i<t.blocks;i++){
    const blockTotal=shortLen+(i>=t.blocks-longBlocks?1:0);
    const dataLen=blockTotal-t.ec;
    const blk=data.slice(offset,offset+dataLen);offset+=dataLen;
    blocks.push({data:blk,ec:fxRsRemainder(blk,divisor)});
  }
  const final=[];
  const maxData=Math.max(...blocks.map(b=>b.data.length));
  for(let i=0;i<maxData;i++)for(const b of blocks)if(i<b.data.length)final.push(b.data[i]);
  for(let i=0;i<t.ec;i++)for(const b of blocks)final.push(b.ec[i]);
  const finalBits=[];final.forEach(b=>{for(let i=7;i>=0;i--)finalBits.push((b>>>i)&1);});
  const remainder=[0,0,7,7,7,7,0,0,0,0,0][version];
  for(let i=0;i<remainder;i++)finalBits.push(0);
  const size=version*4+17;
  const mod=Array.from({length:size},()=>new Array(size).fill(null));
  const set=(x,y,v)=>{if(x>=0&&x<size&&y>=0&&y<size)mod[y][x]=v;};
  const finder=(x,y)=>{
    for(let dy=-1;dy<=7;dy++)for(let dx=-1;dx<=7;dx++){
      const xx=x+dx,yy=y+dy;
      if(xx<0||xx>=size||yy<0||yy>=size)continue;
      const inRing=dx>=0&&dx<=6&&dy>=0&&dy<=6&&(dx===0||dx===6||dy===0||dy===6);
      const inCore=dx>=2&&dx<=4&&dy>=2&&dy<=4;
      mod[yy][xx]=(inRing||inCore)?1:0;
    }
  };
  finder(0,0);finder(size-7,0);finder(0,size-7);
  for(let i=8;i<size-8;i++){set(i,6,i%2===0?1:0);set(6,i,i%2===0?1:0);}
  for(const cy of t.align)for(const cx of t.align){
    // 三个角落不画校正图案（会压坏定位图案，版本7以上扫不出就是这个坑）
    const first=t.align[0],last=t.align[t.align.length-1];
    if((cx===first&&cy===first)||(cx===first&&cy===last)||(cx===last&&cy===first))continue;
    // 中间校正图案压在时序线上也要画，不能因中心已占位跳过（版本7以上扫不出就是这个坑）
    for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)
      set(cx+dx,cy+dy,Math.max(Math.abs(dx),Math.abs(dy))!==1?1:0);
  }
  for(let i=0;i<9;i++){if(mod[8][i]===null)mod[8][i]=0;if(mod[i][8]===null)mod[i][8]=0;}
  for(let i=0;i<8;i++){if(mod[8][size-1-i]===null)mod[8][size-1-i]=0;if(mod[size-1-i][8]===null)mod[size-1-i][8]=0;}
  if(version>=7){ // 版本信息区先占位，数据填完再写
    for(let i=0;i<6;i++)for(let j=0;j<3;j++){mod[i][size-11+j]=0;mod[size-11+j][i]=0;}
  }
  set(8,size-8,1); // 暗模块
  let bitIdx=0;
  for(let right=size-1;right>=1;right-=2){
    if(right===6)right=5;
    for(let vert=0;vert<size;vert++){
      for(let j=0;j<2;j++){
        const x=right-j;
        const upward=((right+1)&2)===0;
        const y=upward?size-1-vert:vert;
        if(mod[y][x]===null){
          let bit=bitIdx<finalBits.length?finalBits[bitIdx++]:0;
          if((x+y)%2===0)bit^=1;
          mod[y][x]=bit;
        }
      }
    }
  }
  const fmtData=(0<<3)|0;
  let rem=fmtData;
  for(let i=0;i<10;i++)rem=(rem<<1)^(((rem>>>9)&1)?0x537:0);
  const fmt=((fmtData<<10)|(rem&0x3ff))^0x5412;
  const fmtBit=i=>((fmt>>>i)&1);
  for(let i=0;i<=5;i++)set(8,i,fmtBit(i));
  set(8,7,fmtBit(6));set(8,8,fmtBit(7));set(7,8,fmtBit(8));
  for(let i=9;i<15;i++)set(14-i,8,fmtBit(i));
  for(let i=0;i<8;i++)set(size-1-i,8,fmtBit(i));
  for(let i=8;i<15;i++)set(8,size-15+i,fmtBit(i));
  set(8,size-8,1);
  if(version>=7){
    let vrem=version;
    for(let i=0;i<12;i++)vrem=(vrem<<1)^(((vrem>>>11)&1)?0x1f25:0);
    const vbits=(version<<12)|(vrem&0xfff);
    for(let i=0;i<18;i++){
      const bit=(vbits>>>i)&1;
      set(size-11+i%3,Math.floor(i/3),bit);
      set(Math.floor(i/3),size-11+i%3,bit);
    }
  }
  return mod;
}
function fxQrSvg(text){
  const mod=fxQrMatrix(text);
  if(!mod)return null; // 超容量：不生成残缺二维码
  const n=mod.length,quiet=4,total=n+quiet*2;
  let path="";
  for(let y=0;y<n;y++)for(let x=0;x<n;x++)
    if(mod[y][x])path+=`M${x+quiet} ${y+quiet}h1v1h-1z`;
  return `<svg viewBox="0 0 ${total} ${total}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="二维码"><rect width="${total}" height="${total}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

/* ---------- 特殊实用卡片 / 纪念档案 ---------- */
function fxLatest(list,key){
  const arr=(list||[]).filter(r=>r[key]).slice().sort((a,b)=>String(b[key]).localeCompare(String(a[key])));
  return arr[0]||null;
}
/* ---------- 1.3.25 紧急医疗卡：应用内一屏速看（离线，导出保留） ---------- */
function fxEmergencyParts(p){
  fxEnsure(p);
  const e=db.emergency||{}, owner=fxOwner(p);
  const byDateDesc=(a,b)=>String(b.date||b.start_date||"").localeCompare(String(a.date||a.start_date||""));
  // 既往重大疾病：手填 + 全部疗程（含已痊愈）+ 手术
  const major=[];
  if(p.major_diseases)major.push({text:p.major_diseases,badge:p.major_diseases_status});
  for(const c of (p.illnesses||[]).slice().sort(byDateDesc))
    major.push({text:`${c.title}（${c.status||"治疗中"}${c.start_date?"，"+fmtDate(c.start_date)+" 开始":""}）`});
  for(const r of (p.surgeries||[]).slice().sort(byDateDesc))
    major.push({text:`手术：${r.name||""}（${fmtDate(r.date)}${r.hospital?" · "+r.hospital:""}）`});
  // 当前用药（1.3.32）：只标有效的正在服用；已停药/已结束/状态未确认分开列，不混为当前
  const meds=[],medHistory=[];
  for(const r of p.meds||[]){
    if(medIsCurrent(r))meds.push(medLabel(r));
    else medHistory.push(medLabel(r));
  }
  for(const c of p.illnesses||[]){
    for(const m of c.meds||[]){
      const start=m.start_date||c.start_date||"";
      const end=start?addDays(start,(Number(m.days)||1)-1):"";
      const label=`${c.title}：${m.name}${m.dose?" "+m.dose:""}，一天${m.times_per_day}次`
        +(start?`，${fmtDate(start)} 开始`:"")+(end?`，${fmtDate(end)} 结束`:"")
        +(typeof medHistoryText==="function"&&medHistoryText(m)?`，${medHistoryText(m)}`:"")
        +(confirmLabel(m.confirmed_status)?"（"+confirmLabel(m.confirmed_status)+"）":"");
      const active=c.status!=="痊愈"&&(!start||start<=todayStr())&&(!end||end>=todayStr())
        &&m.status!=="已停药"&&m.status!=="已完成";
      if(active)meds.push(label);else medHistory.push(label+(c.status==="痊愈"?"（疗程已痊愈）":"（已结束）"));
    }
  }
  // 重要医疗历史：最近就诊（含复诊建议）+ 最近疫苗
  const history=(p.visits||[]).slice().sort(byDateDesc).slice(0,5)
    .map(r=>[fmtDate(r.date),r.hospital,r.reason,r.result,r.followup_advice?"复诊建议："+r.followup_advice:""].filter(Boolean).join(" · "));
  const lastVac=fxLatest(p.vaccines,"date");
  if(lastVac)history.push(`最近疫苗：${lastVac.name} ${fmtDate(lastVac.date)}${lastVac.next_date?"，下次 "+fmtDate(lastVac.next_date):""}`);
  const contacts=[["主人",[owner.name,owner.phone].filter(Boolean).join(" ")],
    ["紧急联系人",[e.name,e.phone].filter(Boolean).join(" ")],
    ["常用医院 / 兽医",[p.vet_name||e.vet,p.vet_phone||e.vet_phone].filter(Boolean).join(" ")]]
    .filter(([,v])=>v);
  return {major,meds,medHistory,history,contacts,owner,e};
}
function fxEmergencyList(items,emptyText){
  return items.length?`<ul>${items.map(x=>`<li>${esc(typeof x==="string"?x:x.text)}${x.badge?confirmBadge(x.badge):""}</li>`).join("")}</ul>`
    :`<p class="emg-none">${esc(emptyText)}</p>`;
}
function openEmergencyCard(p){
  if(!p)return;fxEnsure(p);
  document.getElementById("emergencyOverlay")?.remove();
  const cover=fxCover(p), parts=fxEmergencyParts(p);
  const meta=[p.species,p.breed,ageText(p),p.sex,p.neutered,p.weight_kg?p.weight_kg+" kg":""].filter(Boolean).join(" · ");
  const vetPhone=p.vet_phone||parts.e.vet_phone||"";
  const contactPhone=parts.e.phone||parts.owner.phone||"";
  const o=document.createElement("div");
  o.id="emergencyOverlay";o.className="emg-overlay";o.setAttribute("role","dialog");o.setAttribute("aria-label",p.name+"的紧急医疗卡");
  o.innerHTML=`<div class="emg-sheet">
    <div class="emg-head">${cover?`<img src="${cover.data_url}" alt="">`:`<span class="emg-fallback">${p.species==="猫"?"🐱":p.species==="狗"?"🐶":p.species==="兔子"?"🐰":p.species==="仓鼠"?"🐹":p.species==="鸟"?"🐦":p.species==="鱼"?"🐠":"🐾"}</span>`}
      <div><h2>🚑 ${esc(p.name)}</h2><p>${esc(meta||"基本信息未填全")}</p>
      <p>紧急医疗卡 · 离线速看，给兽医看这一屏</p></div></div>
    ${p.allergy?`<div class="emg-alert">⚠ 过敏 / 忌口：${esc(p.allergy)}${confirmBadge(p.allergy_status)}</div>`
      :`<div class="emg-alert" style="background:#fff3da;border-color:#f0cf8a;color:#92580a">过敏 / 忌口：档案里未记录（不等于没有过敏）</div>`}
    <div class="emg-sec"><h3>既往重大疾病（含已痊愈）${p.major_diseases?confirmBadge(p.major_diseases_status):""}</h3>
      ${fxEmergencyList(parts.major,"未记录。得过的大病、做过的手术记到档案里，突发时兽医要看。")}</div>
    <div class="emg-sec"><h3>当前用药（正在服用）</h3>${fxEmergencyList(parts.meds,"未记录正在服用的药。旧喂药记录没标状态的不算当前用药，在下面历史里。")}</div>
    <div class="emg-sec"><h3>历史 / 未确认用药</h3>${fxEmergencyList(parts.medHistory,"无。已停药、已结束或没标状态的药会列在这里，不冒充当前用药。")}</div>
    <div class="emg-sec"><h3>重要医疗历史（最近就诊 / 疫苗）</h3>${fxEmergencyList(parts.history,"未记录就诊历史。")}</div>
    <div class="emg-sec"><h3>特殊注意事项</h3>
      ${p.special_notes?`<p>${esc(p.special_notes)}</p>`:`<p class="emg-none">未填写。在档案页“特殊注意事项”里填，如怕生、麻醉注意、不能剧烈运动。</p>`}</div>
    <div class="emg-sec"><h3>紧急联系人</h3>
      ${parts.contacts.length?parts.contacts.map(([k,v])=>`<p><b>${esc(k)}：</b>${esc(v)}</p>`).join("")
        :`<p class="emg-none">未填写。去提醒页填紧急联系，或在档案页填主人和兽医电话。</p>`}</div>
    <div class="emg-actions">
      <button type="button" class="primary" id="emgExportBtn">分享 / 导出紧急医疗卡（离线文件）</button>
      ${vetPhone?`<a class="emg-call" href="tel:${esc(String(vetPhone).replace(/[^0-9+]/g,""))}">📞 打给兽医</a>`:""}
      ${contactPhone?`<a class="emg-call" href="tel:${esc(String(contactPhone).replace(/[^0-9+]/g,""))}">📞 打给联系人</a>`:""}
      <button type="button" id="emgEditBtn">编辑过敏 / 病史标记</button>
      <button type="button" id="emgCloseBtn">关闭</button>
    </div>
    <p class="hint" style="margin-top:12px">内容为饲主自行记录；标“已确认（兽医确诊）”的是兽医确认过的，“未确认（主人自记）”请兽医再核实。</p>
  </div>`;
  document.body.appendChild(o);
  o.scrollTop=0;
  o.querySelector("#emgCloseBtn").addEventListener("click",()=>o.remove());
  o.addEventListener("click",ev=>{if(ev.target===o)o.remove();});
  o.querySelector("#emgExportBtn").addEventListener("click",async()=>{
    const prev=currentPet;currentPet=p;
    try{await fxExportCard("emergency","pet-emergency-card",true);}
    finally{currentPet=prev;}
  });
  o.querySelector("#emgEditBtn").addEventListener("click",()=>{
    o.remove();openPet(p.id,"basic");
    setTimeout(()=>viewEl("pf-allergy")?.scrollIntoView({block:"center"}),80);
  });
}
window.__openEmergencyCard=openEmergencyCard;
function fxCardBody(kind,p){
  fxEnsure(p);
  const owner=fxOwner(p),cover=fxCover(p),e=db.emergency||{};
  const coverHtml=cover?`<img class="cover" src="${cover.data_url}" alt="">`:"";
  const basic=[["名字",p.name],["种类 / 品种",[p.species,p.breed].filter(Boolean).join(" · ")],
    ["性别",p.sex],["年龄",ageText(p)],["出生日期",p.birth_date?fmtDate(p.birth_date):p.age_text],
    ["毛色 / 特征",p.color],["芯片号",p.chip_no],["绝育",p.neutered],
    ["体重",p.weight_kg?p.weight_kg+" kg":""],
    ["身高 / 体长",[p.height_cm?p.height_cm+" 厘米":"",p.body_length_cm?p.body_length_cm+" 厘米":""].filter(Boolean).join(" / ")],
    ["来源",[p.adopt_source,p.adopt_source_detail].filter(Boolean).join(" · ")],["到家日期",p.adopt_date?fmtDate(p.adopt_date):""],
    ["性格",p.personality],["生活习惯",p.habits]];
  if(kind==="identity"){
    const qrText=["宠物档案","名字："+p.name,
      owner.name||owner.phone?"主人："+[owner.name,owner.phone].filter(Boolean).join(" "):"",
      p.chip_no?"芯片："+p.chip_no:"",
      p.allergy?"过敏："+p.allergy:""].filter(Boolean).join("\n");
    const qrSvg=fxQrSvg(qrText);
    return `<h1>🐾 ${esc(p.name)}的身份卡</h1><p class="sub">${qrSvg?"扫码能看到名字和主人联系方式":"信息太长，二维码放不下，已不生成残缺二维码；完整信息在下方，照样能看能联系"}</p>${coverHtml}
      ${qrSvg?`<div class="qr">${qrSvg}</div>`:`<p class="alert">⚠ 二维码内容超出容量（上限约 ${FX_QR_MAX_BYTES} 字节），为免扫出残缺的电话或过敏信息，本卡不带二维码。缩短过敏备注后可重新生成。</p>`}${fxRows(basic)}
      ${fxRows([["主人",owner.name],["主人电话",owner.phone],["过敏 / 忌口",p.allergy]])}`;
  }
  if(kind==="lost"){
    return `<h1>🔎 寻宠启事：${esc(p.name)}</h1>
      <p class="big">我家${esc(p.species||"宠物")}走丢了，看到请联系主人，万分感谢！</p>${coverHtml}
      ${fxRows([...basic,["走失时间",fxActiveLost(p)?fmtDate(fxActiveLost(p).lost_date):""],["走失地点",fxActiveLost(p)?.lost_place||""],["性格",p.personality||p.note],["生活习惯",p.habits],["主人",owner.name],["主人电话",owner.phone]])}
      <p class="alert">联系电话：${esc(owner.phone||"（请先在档案页填主人电话）")}</p>`;
  }
  if(kind==="emergency"){
    const parts=fxEmergencyParts(p);
    const joinItems=items=>items.map(x=>(typeof x==="string"?x:x.text)
      +(x.badge&&confirmLabel(x.badge)?"（"+confirmLabel(x.badge)+"）":"")).join("；");
    return `<h1>🚑 ${esc(p.name)}的紧急医疗卡</h1>${coverHtml}
      ${p.allergy?`<p class="alert">⚠ 过敏 / 忌口：${esc(p.allergy)}${confirmLabel(p.allergy_status)?"（"+esc(confirmLabel(p.allergy_status))+"）":""}</p>`
        :`<p class="alert" style="background:#fff3da;color:#92580a">过敏 / 忌口：档案里未记录（不等于没有过敏）</p>`}
      ${fxRows([...basic,
        ["既往重大疾病（含已痊愈）",joinItems(parts.major)],
        ["当前用药（正在服用）",parts.meds.join("；")],
        ["历史 / 未确认用药",parts.medHistory.join("；")],
        ["重要医疗历史",parts.history.join("；")],
        ["特殊注意事项",p.special_notes],
        ...parts.contacts])}
      <p class="sub">标“已确认（兽医确诊）”的是兽医确认过的，“未确认（主人自记）”请兽医再核实。</p>`;
  }
  if(kind==="boarding"){
    const meds=(p.meds||[]).map(r=>[r.name,r.dose,r.note].filter(Boolean).join(" ")).join("；");
    const courseMeds=(p.illnesses||[]).filter(c=>c.status!=="痊愈")
      .flatMap(c=>(c.meds||[]).map(m=>`${c.title}：${m.name}${m.dose?" "+m.dose:""}，一天${m.times_per_day}次`)).join("；");
    return `<h1>🏠 ${esc(p.name)}的寄养交接单</h1>${coverHtml}
      ${fxRows([...basic,
        ["主粮",p.food_name],["每天吃多少",p.food_daily_g?p.food_daily_g+" 克":""],
        ["饮食习惯",p.diet_habit],["过敏 / 忌口",p.allergy],
        ["日常用药",meds],["疗程用药",courseMeds],
        ["性格",p.personality||p.note],["生活习惯",p.habits],["注意事项",p.special_notes],
        ["常用医院 / 兽医",[p.vet_name,p.vet_phone].filter(Boolean).join(" ")],
        ["主人",[owner.name,owner.phone].filter(Boolean).join(" ")],
        ["紧急联系人",[e.name,e.phone].filter(Boolean).join(" ")]])}
      <p class="sub">交接时请当面核对喂食量、用药和注意事项。</p>`;
  }
  if(kind==="travel"){
    const vac=(p.vaccines||[]).slice().sort((a,b)=>String(b.date).localeCompare(String(a.date)))
      .map(r=>[r.name,fmtDate(r.date),r.next_date?"下次 "+fmtDate(r.next_date):"",r.note].filter(Boolean).join(" · ")).join("\n");
    const dew=(p.deworms||[]).slice().sort((a,b)=>String(b.date).localeCompare(String(a.date)))
      .map(r=>[r.name,r.kind,fmtDate(r.date)].filter(Boolean).join(" · ")).join("\n");
    const certs=(p.photos||[]).filter(a=>["证件","疫苗本","疫苗证明"].includes(a.category||""));
    return `<h1>🧳 ${esc(p.name)}的旅行资料包</h1>${coverHtml}${fxRows(basic)}
      <h2>疫苗记录</h2><p style="white-space:pre-line">${esc(vac||"暂无记录，出行前先确认疫苗是否在有效期")}</p>
      <h2>驱虫记录</h2><p style="white-space:pre-line">${esc(dew||"暂无记录")}</p>
      <h2>证件 / 疫苗本照片</h2>
      ${certs.length?certs.map(a=>`<p class="sub">${esc(a.category)} · ${esc(fmt(a.created_at))}</p><img class="cover" src="${a.data_url}" alt="">`).join("")
        :`<p class="sub">档案里还没有证件或疫苗本照片，去照片页拍一张存进来。</p>`}
      ${fxRows([["主人",owner.name],["主人电话",owner.phone],["常用兽医",[p.vet_name,p.vet_phone].filter(Boolean).join(" ")]])}
      <p class="sub">提醒：跨地区出行可能需要动物检疫合格证明，提前问当地检疫站或承运方，本资料包不能代替官方证明。</p>`;
  }
  if(kind==="memorial"){
    const ev=collectTimeline(p).slice().reverse();
    const photos=(p.photos||[]).slice(-12);
    return `<h1>🕯️ 纪念${esc(p.name)}</h1>
      <p class="sub">${p.birth_date?esc(fmtDate(p.birth_date)):""}${p.deceased_date?" — "+esc(fmtDate(p.deceased_date)):""} · ${esc(ageText(p))}</p>
      ${coverHtml}${fxRows(basic)}
      ${p.memorial_note?`<h2>想对它说的话</h2><p style="white-space:pre-line">${esc(p.memorial_note)}</p>`:""}
      <h2>它的一生</h2>
      ${ev.length?`<table>${ev.map(x=>`<tr><td>${esc(x.date?fmtDate(x.date):"")}</td><td>${x.icon} ${esc(x.title)}${x.meta?" · "+esc(x.meta):""}</td></tr>`).join("")}</table>`:`<p class="sub">暂无记录</p>`}
      ${photos.length?`<h2>照片</h2>`+photos.map(a=>`<p class="sub">${esc(fmt(a.created_at))}</p><img class="cover" src="${a.data_url}" alt="">`).join(""):""}
      <p class="sub">档案会一直留在这台手机上，记得导出备份，别让回忆跟着手机一起丢。</p>`;
  }
  return "";
}
const FX_CARDS=[
  ["identity","🪪 身份卡（带二维码）","pet-id-card"],
  ["lost","🔎 走失信息卡","pet-lost-card"],
  ["emergency","🚑 紧急医疗卡","pet-emergency-card"],
  ["boarding","🏠 寄养交接单","pet-boarding"],
  ["travel","🧳 旅行资料包","pet-travel"],
  ["memorial","🕯️ 离世纪念档案","pet-memorial"]];
async function fxExportCard(kind,fileBase,skipPhoneCheck){
  if(!currentPet)return;
  const p=currentPet;
  if(!skipPhoneCheck&&(kind==="lost"||kind==="identity")&&!fxOwner(p).phone){
    const ok=await showModal({title:"还没填主人电话",
      text:"卡片上没有联系电话，捡到的人联系不上你。先在下面“主人与纪念”里填电话再导出？",
      okText:"先去填",cancelText:"照样导出"});
    if(ok===true){switchTab("cards");setTimeout(()=>viewEl("fxOwnerForm")?.scrollIntoView({block:"center"}),80);return;}
    if(ok===null)return;
  }
  fxExport(fxCardHtml(p.name+"的卡片",fxCardBody(kind,p)),`${fileBase}-${todayStr()}.html`,"text/html");
}
function fxInjectCards(){
  const form=viewEl("petForm");
  if(!form||viewEl("fxCardsCard"))return;
  const div=document.createElement("section");
  div.className="card";div.id="fxCardsCard";
  div.innerHTML=`
  <h2 style="margin-top:0">🪪 实用卡片（一键生成，可分享可打印）</h2>
  <p class="hint">身份卡带二维码，扫码看名字和主人电话；紧急医疗卡点开一屏速看（页内可导出分享）；走失卡、寄养交接单、旅行资料包都用档案里已有数据生成，不用重复填。</p>
  <div class="grid">${FX_CARDS.map(([k,label])=>`<button type="button" data-fx-card="${k}">${label}</button>`).join("")}</div>
  <h2 style="margin-top:24px">主人与纪念</h2>
  <form id="fxOwnerForm" class="grid">
    <label>主人姓名<input name="owner_name" placeholder="卡片上显示"></label>
    <label>主人电话<input name="owner_phone" type="tel" inputmode="tel" placeholder="走失卡、身份卡联系用"></label>
    <label>离世日期（没离世别填）<input name="deceased_date" type="date"></label>
    <label>纪念的话<input name="memorial_note" placeholder="想对它说的话，可空"></label>
    <button class="primary" type="submit">保存主人与纪念信息</button>
  </form>
  <p class="hint" id="fxMemorialHint"></p>`;
  (viewEl("cardsPanelBody")||form.parentNode).appendChild(div);
  div.querySelectorAll("[data-fx-card]").forEach(b=>b.addEventListener("click",()=>{
    const c=FX_CARDS.find(x=>x[0]===b.dataset.fxCard);
    if(!c)return;
    if(c[0]==="emergency"){openEmergencyCard(currentPet);return;}
    fxExportCard(c[0],c[2]);
  }));
  viewEl("fxOwnerForm").addEventListener("submit",async e=>{
    e.preventDefault();if(!currentPet)return;
    const d=formObj(e.currentTarget);
    if(d.deceased_date&&d.deceased_date>todayStr()){toast("离世日期不能晚于今天");return;}
    if(d.deceased_date&&!currentPet.deceased_date){
      const ok=await showModal({title:"开启纪念档案？",
        text:`填了离世日期后，${currentPet.name}的提醒会全部停掉，档案变成纪念档案一直保留。填错了可以把日期清空改回来。`,
        okText:"确认开启"});
      if(ok!==true)return;
    }
    currentPet.owner_name=(d.owner_name||"").trim();
    currentPet.owner_phone=(d.owner_phone||"").trim();
    currentPet.deceased_date=d.deceased_date||"";
    currentPet.is_memorial=!!d.deceased_date;
    currentPet.memorial_note=d.memorial_note||"";
    currentPet.updated_at=nowIso();saveDb();remindersCache=null;
    fxFillOwnerForm();fillForm(currentPet);
    toast(currentPet.is_memorial?"纪念档案已开启，提醒已停，档案会一直保留":"主人信息已保存");
  });
}
function fxFillOwnerForm(){
  const f=viewEl("fxOwnerForm");if(!f||!currentPet)return;
  for(const k of ["owner_name","owner_phone","deceased_date","memorial_note"]){
    const el=f.elements.namedItem(k);if(el)el.value=currentPet[k]??"";
  }
  const hint=viewEl("fxMemorialHint");
  if(hint)hint.textContent=fxIsMemorial(currentPet)
    ?`🕯️ ${currentPet.name}已开启纪念档案（离世日期 ${fmtDate(currentPet.deceased_date)}），提醒已全部停掉，记录和照片都保留。上面点“离世纪念档案”可导出它的一生。`
    :"";
}

/* ---------- 本地智能（规则解析，不联网、不诊断） ---------- */
function fxParseQuick(text,pet){
  const t=String(text||"").trim();if(!t)return null;
  const num=(re)=>{const m=t.match(re);return m?Number(m[1]):null;};
  // 查询类
  if(/上次|最近一次|什么时候/.test(t)){
    if(/疫苗/.test(t)){const r=fxLatest(pet.vaccines,"date");return{query:r?`上次疫苗：${r.name}，${fmtDate(r.date)}${r.next_date?"，下次 "+fmtDate(r.next_date):""}`:"还没记过疫苗。"};}
    if(/驱虫/.test(t)){const r=fxLatest(pet.deworms,"date");return{query:r?`上次驱虫：${r.name}，${fmtDate(r.date)}${r.next_date?"，下次 "+fmtDate(r.next_date):""}`:"还没记过驱虫。"};}
    if(/体重|称重/.test(t)){const r=fxLatest(pet.weights,"date");return{query:r?`最近体重：${r.weight_kg} 公斤，${fmtDate(r.date)}`:"还没记过体重。"};}
    if(/洗澡/.test(t)){const r=fxLatest((pet.cares||[]).filter(x=>x.kind==="洗澡"),"date");return{query:r?`上次洗澡：${fmtDate(r.date)}`:"还没记过洗澡。"};}
    if(/体检/.test(t))return{query:pet.checkup_last_date?`上次体检：${fmtDate(pet.checkup_last_date)}${pet.checkup_next_date?"，下次 "+fmtDate(pet.checkup_next_date):""}`:"还没记过体检。"};
    if(/就诊|看病|医院/.test(t)){const r=fxLatest(pet.visits,"date");return{query:r?`最近就诊：${fmtDate(r.date)} ${r.hospital||""} ${r.reason||""}`.trim():"还没记过就诊。"};}
  }
  if(/多少岁|几岁|年龄/.test(t))return{query:`${pet.name}${ageText(pet)||"年龄未填出生日期"}`};
  if(/下次|到期|提醒/.test(t)){
    const list=collectReminders().filter(r=>r.pet.id===pet.id);
    return{query:list.length?list.slice(0,5).map(r=>`${r.kind}：${r.name}，${fmtDate(r.next_date)}`).join("\n"):"没有待提醒的事。"};
  }
  // 记录类
  let m;
  if(/称重|体重/.test(t)){
    let kg=num(/(\d+(?:\.\d+)?)\s*(?:公斤|kg|千克)/i);
    if(kg===null){const jin=num(/(\d+(?:\.\d+)?)\s*斤/);if(jin!==null)kg=jin/2;}
    if(kg===null)kg=num(/(\d+(?:\.\d+)?)/);
    if(kg>0&&kg<=300)return{label:`体重记录：${kg} 公斤（今天）`,apply:p=>{
      p.weights.push({id:uid(),date:todayStr(),weight_kg:String(kg),note:"一句话记录"});
      syncProfileWeight(p);}};
    return{error:"没看懂体重数字，如“今天称重 4.5 公斤”或“体重 9 斤”。"};
  }
  if(m=t.match(/(?:喂了|吃了|喂食|吃饭).*?(\d+(?:\.\d+)?)\s*(克|g|公斤|kg)?/i))
    return{label:`喂食记录：${m[1]} ${m[2]||"克"}（今天）`,apply:p=>{
      p.daily_logs.push({id:uid(),kind:"喂食",date:todayStr(),value:m[1],unit:m[2]||"克",note:"一句话记录"});}};
  if(m=t.match(/(?:喝水|饮水).*?(\d+(?:\.\d+)?)\s*(毫升|ml|升)?/i))
    return{label:`饮水记录：${m[1]} ${m[2]||"毫升"}（今天）`,apply:p=>{
      p.daily_logs.push({id:uid(),kind:"饮水",date:todayStr(),value:m[1],unit:m[2]||"毫升",note:"一句话记录"});}};
  if(/排便|拉屎|大便|拉稀|腹泻/.test(t)){
    const state=/拉稀|腹泻|稀/.test(t)?"拉稀":/正常/.test(t)?"正常":"已排便";
    return{label:`排便记录：${state}（今天）`,apply:p=>{
      p.daily_logs.push({id:uid(),kind:"排便",date:todayStr(),value:state,unit:"",note:"一句话记录"});}};
  }
  if(m=t.match(/(?:遛弯|遛狗|运动|散步|活动).*?(\d+(?:\.\d+)?)\s*(分钟|小时)?/))
    return{label:`运动记录：${m[1]} ${m[2]||"分钟"}（今天）`,apply:p=>{
      p.daily_logs.push({id:uid(),kind:"运动",date:todayStr(),value:m[1],unit:m[2]||"分钟",note:"一句话记录"});}};
  if(/洗澡/.test(t))
    return{label:"护理记录：洗澡（今天）",apply:p=>{
      p.cares.push({id:uid(),kind:"洗澡",date:todayStr(),next_date:"",note:"一句话记录"});}};
  if(/剪指甲/.test(t))
    return{label:"护理记录：剪指甲（今天）",apply:p=>{
      p.cares.push({id:uid(),kind:"剪指甲",date:todayStr(),next_date:"",note:"一句话记录"});}};
  if(m=t.match(/驱虫(?:了)?\s*([^\s，。,]{0,12})?/)){
    const name=(m[1]||"").replace(/^(了|用的?)/,"")||"驱虫药";
    return{label:`驱虫记录：${name}（今天，下次自动排三个月后）`,apply:p=>{
      p.deworms.push({id:uid(),name,kind:"体内外",date:todayStr(),next_date:addDays(todayStr(),90),cycle_days:"90",note:"一句话记录"});}};
  }
  if(m=t.match(/(?:打了|接种了?)?\s*([^\s，。,]{1,12}?疫苗|狂犬|猫三联|犬四联)/)){
    const name=m[1];
    return{label:`疫苗记录：${name}（今天，下次自动排一年后）`,apply:p=>{
      p.vaccines.push({id:uid(),name,date:todayStr(),next_date:addDays(todayStr(),365),cycle_days:"365",note:"一句话记录"});}};
  }
  if(m=t.match(/买了\s*([^\s，。,]{1,16}?)(?:\s*(\d+(?:\.\d+)?)\s*元)?(?:$|[，。,])/)){
    const name=m[1],cost=m[2]||"";
    return{label:`购买记录：${name}${cost?"，"+cost+" 元":""}（今天）`,apply:p=>{
      p.purchases.push({id:uid(),name,date:todayStr(),amount:"",cost,note:"一句话记录"});}};
  }
  if(m=t.match(/(?:花了|花费)\s*(\d+(?:\.\d+)?)\s*元/))
    return{label:`购买记录：花费 ${m[1]} 元（今天）`,apply:p=>{
      p.purchases.push({id:uid(),name:"用品",date:todayStr(),amount:"",cost:m[1],note:"一句话记录"});}};
  return{error:"没看懂。可以这样说：今天称重4.5公斤 / 喂了60克 / 喝水200毫升 / 排便正常 / 遛弯30分钟 / 今天洗澡了 / 驱虫了 / 上次疫苗什么时候。"};
}
async function fxQuickFlow(){
  if(!currentPet)return;
  const pet=currentPet;fxEnsure(pet);
  const text=await showModal({title:"一句话记录 / 查询",
    text:"在本机解析，不联网。记录会先让你确认再保存。\n如：今天称重4.5公斤、喂了60克、排便正常、遛弯30分钟、上次驱虫什么时候。",
    input:true,placeholder:"说一句话",label:"内容",okText:"解析"});
  if(!text||!text.trim())return;
  const r=fxParseQuick(text,pet);
  if(!r)return;
  if(r.query){await showModal({title:"查询结果",text:r.query,okText:"知道了",cancelText:"关闭"});return;}
  if(r.error){toast(r.error,5200);return;}
  const ok=await showModal({title:"确认记录？",text:r.label+"\n\n原话："+text.trim(),okText:"保存记录"});
  if(ok!==true)return;
  r.apply(pet);pet.updated_at=nowIso();saveDb();remindersCache=null;
  fillForm(pet);fxRenderDailyExtra();
  if(renderedPanels.has("daily"))renderDaily();
  if(renderedPanels.has("health")){renderHealth();renderMeds();}
  if(renderedPanels.has("visits"))renderWeights();
  toast("已记录："+r.label);
}
function fxClassifyPhotos(){
  if(!currentPet)return;
  const pet=currentPet;fxEnsure(pet);
  const rules=[["血常规",/血常规/],["生化",/生化/],["影像",/影像|B超|超声|X光|拍片|CT|核磁/i],
    ["手术资料",/手术/],["疫苗证明",/疫苗证明|免疫证明/],["诊断报告",/诊断报告|诊断书|化验单|检查报告/],
    ["疫苗本",/疫苗|免疫|接种/],["证件",/证件|芯片|登记|检疫|合格证|护照/],
    ["就诊",/医院|就诊|化验|报告|处方|兽医|检查单/],["生病",/生病|拉稀|呕吐|伤口|皮肤|咳嗽|症状/]];
  let changed=0;
  for(const a of pet.photos){
    const hay=[a.note||"",a.filename||""].join(" ");
    for(const [cat,re] of rules){
      if(re.test(hay)&&(a.category||"日常")!==cat){a.category=cat;changed++;break;}
    }
  }
  // 按年月统计
  const months={};
  for(const a of pet.photos){
    const key=String(a.created_at||"").slice(0,7)||"未知月份";
    months[key]=(months[key]||0)+1;
  }
  const monthText=Object.keys(months).sort().reverse().slice(0,12)
    .map(k=>`${k}：${months[k]} 张`).join(" · ");
  if(changed){pet.updated_at=nowIso();saveDb();renderPhotos();}
  toast(changed?`按备注和文件名自动归类了 ${changed} 张。${monthText}`
    :`没有可自动归类的照片（靠备注/文件名里的关键词）。${monthText||"暂无照片"}`,6200);
}
function fxHealthSummary(pet,days){
  fxEnsure(pet);
  const since=addDays(todayStr(),-days);
  const inRange=d=>d&&d>=since;
  const weights=pet.weights.filter(r=>inRange(r.date)).sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  const wText=weights.length>=2
    ?`体重 ${weights[0].weight_kg} → ${weights[weights.length-1].weight_kg} 公斤（${weights.length} 次记录）`
    :weights.length?`体重 ${weights[0].weight_kg} 公斤（1 次记录）`:"这段时间没记体重";
  const dailyKind={};
  for(const r of pet.daily_logs)if(inRange(r.date))dailyKind[r.kind]=(dailyKind[r.kind]||0)+1;
  const spend=(pet.visits.filter(r=>inRange(r.date)).reduce((s,r)=>s+fxNum(r.cost),0))
    +(pet.purchases.filter(r=>inRange(r.date)).reduce((s,r)=>s+fxNum(r.cost),0));
  const reminders=collectReminders().filter(r=>r.pet.id===pet.id);
  const overdue=reminders.filter(r=>daysUntil(r.next_date)<0);
  const upcoming=reminders.filter(r=>{const n=daysUntil(r.next_date);return n>=0&&n<=30;});
  return {since,wText,dailyKind,spend,overdue,upcoming,
    vaccines:pet.vaccines.filter(r=>inRange(r.date)).length,
    deworms:pet.deworms.filter(r=>inRange(r.date)).length,
    visits:pet.visits.filter(r=>inRange(r.date)).length,
    photos:pet.photos.filter(a=>inRange(String(a.created_at||"").slice(0,10))).length,
    illnesses:pet.illnesses.filter(c=>inRange(c.start_date)).length};
}
async function fxSummaryFlow(){
  if(!currentPet)return;
  const pet=currentPet;
  const choice=await showChoiceModal({title:"健康阶段总结",
    text:"只汇总你已录入的记录，不做诊断；没记录不等于没发生。选时间范围：",
    choices:[{label:"最近 30 天",value:30},{label:"最近 90 天",value:90},{label:"最近一年",value:365}]});
  if(!choice)return;
  const s=fxHealthSummary(pet,choice);
  const dailyText=Object.entries(s.dailyKind).map(([k,v])=>`${k} ${v} 次`).join("、")||"暂无日常记录";
  const missing=[];
  if(!pet.birth_date)missing.push("出生日期");
  if(!pet.allergy)missing.push("过敏 / 忌口（未记录不等于没有过敏）");
  if(!pet.vaccines.length)missing.push("疫苗记录");
  if(!pet.deworms.length)missing.push("驱虫记录");
  if(!pet.weights.length)missing.push("体重记录");
  if(!pet.visits.length)missing.push("就诊记录");
  if(!pet.checkup_next_date)missing.push("定期体检提醒");
  const body=`<h1>📋 ${esc(pet.name)}的阶段总结</h1>
    <p class="sub">${esc(fmtDate(s.since))} 至 ${esc(fmtDate(todayStr()))} · 只汇总已录入的数据，不代替兽医判断</p>
    <p class="alert" style="background:#fff3da;color:#92580a">数据完整性说明：本总结仅基于档案里已录入的记录统计。未记录不能等同于没有发生，数字为 0 只代表没记，不代表没做过、没生过病。${missing.length?"当前缺失的关键资料："+esc(missing.join("、"))+"。补齐后总结才更可信。":"关键资料基本齐全。"}请勿把本总结当作专业健康诊断。</p>
    ${fxRows([["年龄",ageText(pet)],["体重变化",s.wText],
      ["疫苗 / 驱虫",`疫苗 ${s.vaccines} 次 · 驱虫 ${s.deworms} 次`],
      ["就诊 / 生病疗程",`就诊 ${s.visits} 次 · 新建疗程 ${s.illnesses} 个`],
      ["日常记录",dailyText],["新增照片",s.photos+" 张"],
      ["花费（就诊+用品）",Math.round(s.spend*100)/100+" 元"],
      ["已过期提醒",s.overdue.length?s.overdue.map(r=>r.kind+"："+r.name).join("；"):"无"],
      ["30天内到期",s.upcoming.length?s.upcoming.map(r=>r.kind+"："+r.name+"（"+fmtDate(r.next_date)+"）").join("；"):"无"]])}`;
  fxExport(fxCardHtml(pet.name+"的阶段总结",body),`pet-summary-${todayStr()}.html`,"text/html");
}
function fxSmartSuggestions(pet){
  fxEnsure(pet);
  if(fxIsMemorial(pet))return[];
  const out=[];
  const lastW=fxLatest(pet.weights,"date");
  if(!lastW)out.push({title:"给"+pet.name+"称一次体重",date:addDays(todayStr(),3),why:"还没有体重记录"});
  else if(daysUntil(lastW.date)<-30)out.push({title:"给"+pet.name+"称体重",date:addDays(todayStr(),3),
    why:"上次称重是 "+fmtDate(lastW.date)+"，超过一个月了"});
  if(!pet.vaccines.length)out.push({title:"确认"+pet.name+"的疫苗记录",date:addDays(todayStr(),7),why:"档案里还没有疫苗记录"});
  if(!pet.deworms.length)out.push({title:"确认"+pet.name+"的驱虫记录",date:addDays(todayStr(),7),why:"档案里还没有驱虫记录"});
  if(!pet.checkup_next_date)out.push({title:"安排"+pet.name+"定期体检",date:addDays(todayStr(),30),why:"还没设定体检提醒"});
  const lastPhoto=fxLatest(pet.photos.map(a=>({date:String(a.created_at||"").slice(0,10)})),"date");
  if(!lastPhoto)out.push({title:"给"+pet.name+"拍第一张成长照片",date:addDays(todayStr(),1),why:"档案里还没有照片"});
  else if(daysUntil(lastPhoto.date)<-30)out.push({title:"给"+pet.name+"拍一张成长照片",date:addDays(todayStr(),1),
    why:"上次拍照是 "+fmtDate(lastPhoto.date)+"，超过一个月了"});
  for(const r of pet.supplies){
    const st=fxSupplyState(r),stock=st.current,low=fxNum(r.low_threshold);
    if((low>0&&stock<=low)||(st.days!==null&&st.days<=7))out.push({title:"补货："+r.name,date:todayStr(),why:`只剩 ${stock} ${r.unit||""}${st.days!==null?"，约还能用 "+st.days+" 天":""}`});
  }
  // 已有同名自定义提醒的不重复建议
  const existing=new Set(pet.custom_reminders.map(r=>r.title));
  return out.filter(s=>!existing.has(s.title));
}
async function fxSmartFlow(){
  if(!currentPet)return;
  const pet=currentPet;
  const list=fxSmartSuggestions(pet);
  if(!list.length){toast("暂时没有智能提醒建议，记录挺齐的");return;}
  const choice=await showChoiceModal({title:"智能提醒建议",
    text:"根据记录缺口在本机生成的建议，选一条加进提醒，或全部加上：",
    choices:[{label:"全部加上（"+list.length+" 条）",value:"all"},
      ...list.map((s,i)=>({label:`${s.title}（${s.why}）`,value:i}))]});
  if(choice===null||choice===undefined)return;
  const add=s=>pet.custom_reminders.push({id:uid(),title:s.title,date:s.date,interval_days:"",note:"智能建议："+s.why});
  if(choice==="all")list.forEach(add);else add(list[choice]);
  pet.updated_at=nowIso();saveDb();remindersCache=null;
  if(renderedPanels.has("health"))renderCustomReminders();
  toast("已加进提醒，到期进提醒页");
}
function fxInjectSmart(){
  const head=viewEl("detailTitle");
  if(!head||viewEl("fxSmartRow"))return;
  const row=document.createElement("div");
  row.id="fxSmartRow";row.className="cards-tools";row.style.margin="0";
  row.innerHTML=`
    <button type="button" id="fxQuickBtn" class="photo-entry">✍️ 一句话记录</button>
    <button type="button" id="fxSummaryBtn" class="photo-entry">📋 阶段总结</button>
    <button type="button" id="fxSmartBtn" class="photo-entry">🔔 智能建议</button>`;
  const extra=viewEl("cardsToolsExtra");
  if(extra)extra.appendChild(row);else head.after(row);
  viewEl("fxQuickBtn").addEventListener("click",fxQuickFlow);
  viewEl("fxSummaryBtn").addEventListener("click",fxSummaryFlow);
  viewEl("fxSmartBtn").addEventListener("click",fxSmartFlow);
  const photoPanel=document.querySelector('[data-panel="photos"]');
  if(photoPanel&&!viewEl("fxClassifyBtn")){
    const btn=document.createElement("button");
    btn.type="button";btn.id="fxClassifyBtn";btn.style.width="100%";
    btn.textContent="🗂 照片自动分类（按备注/文件名关键词）";
    btn.addEventListener("click",fxClassifyPhotos);
    const list=viewEl("photoList");
    if(list)list.before(btn);else photoPanel.appendChild(btn);
  }
}

/* ---------- 数据管理补齐：表格导出 / 加密备份 / 本地自动备份 ---------- */
function fxCsvCell(v){
  let s=String(v??"");
  // 公式注入防护（1.3.35）：先剥掉前导空格/制表/回车/换行/全角空格等绕过字符再判断，
  // 命中 = + - @ | % 公式开头就前置单引号按文本显示；原文其余部分原样保留、原始档案不动
  const stripped=s.replace(/^[\s\u0000-\u001f\u007f\u00a0\u3000\ufeff]+/,"");
  if(/^[=+\-@|%]/.test(stripped)||/^[\t\r]/.test(s))s="'"+s;
  return /[",\n\r]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;
}
function fxExportCsv(){
  const rows=[["宠物","类型","日期","项目","详情","下次日期","花费元"]];
  for(const p of db.pets){
    fxEnsure(p);
    const add=(type,date,item,detail,next,cost)=>rows.push([p.name,type,date||"",item||"",detail||"",next||"",cost??""]);
    add("基本档案",String(p.created_at||"").slice(0,10),[p.species,p.breed,p.sex].filter(Boolean).join(" · "),
      [ageText(p),p.color,p.chip_no?"芯片 "+p.chip_no:"",p.allergy?"过敏 "+p.allergy:""].filter(Boolean).join("；"));
    for(const r of p.vaccines)add("疫苗",r.date,r.name,r.note,r.next_date);
    for(const r of p.deworms)add("驱虫",r.date,r.name,[r.kind,r.note].filter(Boolean).join("；"),r.next_date);
    for(const r of p.meds)add("喂药",r.start_date||r.date,r.name,[r.dose,medStatusOf(r),confirmLabel(r.confirmed_status),r.prescriber_hospital,r.prescriber_vet,r.med_source,typeof medHistoryText==="function"?medHistoryText(r):"",r.note].filter(Boolean).join("；"),r.next_date);
    for(const r of p.visits)add("就诊",r.date,r.reason,[r.hospital,r.result,r.followup_advice?"复诊建议："+r.followup_advice:"",r.note].filter(Boolean).join("；"),"",r.cost);
    for(const r of p.surgeries||[])add("手术",r.date,r.name,[r.hospital,r.result,r.followup_advice?"复诊建议："+r.followup_advice:"",r.note].filter(Boolean).join("；"),"",r.cost);
    for(const r of p.weights)add("体重",r.date,r.weight_kg+" 公斤",r.note);
    for(const r of p.cares)add("护理",r.date,r.kind,r.note,r.next_date);
    for(const r of p.breedings)add("繁殖",r.date,r.kind,r.note,r.due_date);
    for(const r of p.daily_logs)add("日常-"+r.kind,r.date,[r.value,r.unit].filter(Boolean).join(""),r.note);
    for(const r of p.purchases)add("购买",r.date,r.name,[r.amount,r.note].filter(Boolean).join("；"),"",r.cost);
    for(const r of p.food_logs||[])add("食物",r.date,[r.brand,r.product].filter(Boolean).join(" "),[r.ingredients,r.change_reason,r.reaction,r.status,r.note].filter(Boolean).join("；"));
    for(const r of p.behavior_logs||[])add(r.kind,r.date,r.item,[r.progress,r.note].filter(Boolean).join("；"));
    for(const r of p.insurances||[])add("保险",r.start_date,[r.company,r.product].filter(Boolean).join(" "),["保单号"+fxMaskPolicy(r.policy_no),"保障至"+(r.end_date||""),r.coverage,r.note].filter(Boolean).join("；"),"",r.premium);
    for(const r of p.claims||[])add("理赔",r.date,r.reason,[r.status,r.note].filter(Boolean).join("；"),r.claim_amount,r.paid_amount);
    for(const r of p.lost_events||[])add("走失",r.lost_date,r.status,[r.lost_place,r.found_date?"寻回"+r.found_date:"",r.found_place,r.note].filter(Boolean).join("；"));
    for(const r of p.supplies)add("用品库存","",r.name,`剩 ${fxSupplyState(r).current} ${r.unit||""}`);
    for(const c of p.illnesses)add("生病疗程",c.start_date,c.title,c.status,"",courseTotal(c));
    for(const r of p.documents||[])add("证件","",r.name,r.note,r.expiry_date);
    for(const a of p.photos)add("照片",String(a.created_at||"").slice(0,10),a.category||"日常",[a.note,photoLink(p,a)?.label].filter(Boolean).join("；"));
  }
  const csv="\ufeff"+rows.map(r=>r.map(fxCsvCell).join(",")).join("\r\n");
  fxExport(csv,`pet-records-${todayStr()}.csv`,"text/csv");
}
function fxB64(buf){
  let s="";const bytes=new Uint8Array(buf);
  for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(s);
}
function fxUnB64(s){
  const bin=atob(s),bytes=new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);
  return bytes;
}
async function fxDeriveKey(password,salt){
  const base=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveKey"]);
  return crypto.subtle.deriveKey({name:"PBKDF2",salt,iterations:150000,hash:"SHA-256"},
    base,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
}
async function fxExportEncrypted(){
  if(!window.crypto||!crypto.subtle){toast("当前环境不支持加密备份");return;}
  const pw=await showModal({title:"加密备份",
    text:"给备份文件设个密码（至少 8 位）。导入时要输这个密码，忘了就打不开，应用也找不回。密码别和文件放一起。",
    input:true,inputType:"password",label:"备份密码",okText:"加密导出"});
  if(pw===null)return;
  if(String(pw).length<8){toast("密码至少 8 位");return;}
  const pw2=await showModal({title:"再输一次密码",text:"确认密码没输错。",
    input:true,inputType:"password",label:"备份密码",okText:"确认导出"});
  if(pw2===null)return;
  if(pw!==pw2){toast("两次密码不一样，已取消");return;}
  try{
    const salt=crypto.getRandomValues(new Uint8Array(16));
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const key=await fxDeriveKey(String(pw),salt);
    const plain=new TextEncoder().encode(JSON.stringify(backupPayload()));
    const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,plain);
    const envelope={app:"pet-personal-encrypted",backup_version:1,app_version:APP_VERSION,
      exported_at:nowIso(),kdf:"PBKDF2-SHA256-150000",cipher:"AES-GCM-256",
      salt:fxB64(salt),iv:fxB64(iv),data:fxB64(cipher)};
    if(!db._backup)db._backup={};
    db._backup.lastExportAt=nowIso();saveDb(false);renderBackupStatus();
    fxExport(JSON.stringify(envelope),`pet-backup-encrypted-${todayStr()}.json`,"application/json");
    toast("加密备份已导出，密码记好，忘了打不开",5200);
  }catch(e){toast("加密失败："+(e.message||e));}
}
async function decryptBackupData(envelope){
  if(!window.crypto||!crypto.subtle)throw new Error("当前环境不支持解密备份");
  if(!envelope||typeof envelope.salt!=="string"||typeof envelope.iv!=="string"||typeof envelope.data!=="string"
    ||!envelope.salt||!envelope.iv||!envelope.data)
    throw new Error("加密备份文件已损坏，已取消导入，本机数据没动");
  const pw=await showModal({title:"这是加密备份",
    text:`导出时间：${envelope.exported_at?fmt(envelope.exported_at):"未标注"}。输导出时设的密码解密，密码不对会取消导入。`,
    input:true,inputType:"password",label:"备份密码",okText:"解密导入"});
  if(pw===null)throw new Error("已取消导入");
  try{
    const key=await fxDeriveKey(String(pw),fxUnB64(envelope.salt));
    const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:fxUnB64(envelope.iv)},key,fxUnB64(envelope.data));
    return JSON.parse(new TextDecoder().decode(plain));
  }catch(e){throw new Error("密码不对或文件损坏，已取消导入，本机数据没动");}
}
function fxAutoBackupStatus(){
  let last="";
  try{last=localStorage.getItem("petAutoBackupAt")||"";}catch(e){}
  return last;
}
function fxInjectBackup(){
  const exportBtn=viewEl("exportBtn");
  if(!exportBtn||viewEl("fxCsvBtn"))return;
  const card=exportBtn.closest(".card");
  const div=document.createElement("div");
  div.innerHTML=`
  <div class="form-actions" style="margin-top:10px">
    <button id="fxEncryptedBtn" class="primary" type="button">🔒 加密备份导出（推荐）</button>
    <button id="fxCsvBtn" type="button">📊 表格导出（全部记录）</button>
  </div>
  <p class="hint">⚠️ 上面的“导出备份”是未加密的明文文件，含全部档案和电话，谁拿到谁能看。存网盘、发给别人请用加密备份：设密码后导出，导入时输密码解密，忘了密码打不开。表格导出：全部记录一份表格文件，自己看或存电脑，照片本体不在表格里（备份文件里有）。</p>
  <h2 style="margin-top:20px">本地自动备份</h2>
  <p class="hint" id="fxAutoBackupHint"></p>
  <button id="fxAutoBackupBtn" type="button" style="width:100%">立即做一次本地备份</button>
  <p class="hint">每次保存都会在本机轮换保留最近 3 份，主数据损坏会自动从备份恢复。自动备份只防数据损坏，防不了卸载和丢手机，重要档案仍要导出备份文件存到别处。</p>`;
  card.appendChild(div);
  viewEl("fxEncryptedBtn").addEventListener("click",fxExportEncrypted);
  viewEl("fxCsvBtn").addEventListener("click",fxExportCsv);
  const renderAuto=()=>{
    const el=viewEl("fxAutoBackupHint");if(!el)return;
    const last=fxAutoBackupStatus();
    el.textContent=last?`上次手动触发本地备份：${fmt(last)}。平时每次保存也自动轮换备份。`
      :"平时每次保存自动轮换备份（最近 3 份）。点下面可立即再备一份。";
  };
  renderAuto();
  viewEl("fxAutoBackupBtn").addEventListener("click",()=>{
    saveDb(false);
    const ok=flushSave();
    try{localStorage.setItem("petAutoBackupAt",nowIso());}catch(e){}
    renderAuto();
    toast(ok?"本地备份已完成（本机保留最近 3 份）":"备份保存失败，检查手机存储空间");
  });
}

/* ---------- 挂到现有页面（包装原函数，不改原逻辑） ---------- */
const fxOrigEnsureView=ensureView;
ensureView=function(name){
  fxOrigEnsureView(name);
  if(name==="detail"){fxInjectDaily();fxInjectCards();fxInjectSmart();}
  if(name==="sync")fxInjectBackup();
};
const fxOrigSwitchTab=switchTab;
switchTab=function(name){
  fxOrigSwitchTab(name);
  if(!currentPet)return;
  if(name==="daily")fxRenderDailyExtra();
  if(name==="basic")fxFillOwnerForm();
};
const fxOrigRenderDaily=renderDaily;
renderDaily=function(){fxOrigRenderDaily();fxRenderDailyExtra();};
const fxOrigFillForm=fillForm;
fillForm=function(p){
  fxOrigFillForm(p);
  fxFillOwnerForm();
  const title=viewEl("detailTitle");
  if(title&&fxIsMemorial(p)&&!title.querySelector(".fx-memorial-badge")){
    const badge=document.createElement("p");
    badge.className="fx-memorial-badge";
    badge.textContent=`🕯️ 纪念档案 · 离世日期 ${fmtDate(p.deceased_date)} · 已离开 ${Math.max(0,daysSince(p.deceased_date)||0)} 天 · 提醒已停`;
    title.appendChild(badge);
  }
};
const fxOrigCollectReminders=collectReminders;
collectReminders=function(){
  const base=fxOrigCollectReminders().filter(r=>!fxIsMemorial(r.pet));
  const extra=[];
  for(const p of db.pets){
    if(fxIsMemorial(p))continue;
    fxEnsure(p);
    for(const r of p.supplies){
      const st=fxSupplyState(r),stock=st.current,low=fxNum(r.low_threshold),days=st.days;
      if((low>0&&stock<=low)||(days!==null&&days<=7)){
        extra.push({pet:p,kind:"补货",tab:"daily",key:"supplies",recId:r.id,
          name:`${r.name}快用完了（剩 ${stock} ${r.unit||""}${days!==null?"，约还能用 "+days+" 天":""}）`,
          next_date:days!==null?st.runout:todayStr()});
      }
    }
  }
  return base.concat(extra).sort((a,b)=>a.next_date.localeCompare(b.next_date));
};
const fxOrigCompleteReminder=completeReminder;
completeReminder=async function(r){
  if(r.key==="supplies"){
    const p=r.pet;fxEnsure(p);
    const rec=p.supplies.find(x=>x.id===r.recId);if(!rec)return;
    const v=await showModal({title:"补货："+rec.name,
      text:`当前剩 ${fxSupplyState(rec).current} ${rec.unit||""}。填这次补了多少，会叠加并记一笔购买记录。`,
      input:true,inputType:"number",label:"补货数量",okText:"叠加保存"});
    if(v===null)return;
    if(!(Number(v)>0)){toast("补货数量要大于 0");return;}
    fxSupplyRestock(rec,v);
    p.purchases.push({id:uid(),date:todayStr(),name:rec.name,amount:v,cost:"",note:"补货提醒完成"});
    p.updated_at=nowIso();saveDb();remindersCache=null;loadReminders();
    if(currentPet===p)fxRenderDailyExtra();
    toast(`已补货，${rec.name} 现有 ${rec.stock} ${rec.unit||""}`);
    return;
  }
  return fxOrigCompleteReminder(r);
};
const fxOrigCollectTimeline=collectTimeline;
collectTimeline=function(pet){
  const ev=fxOrigCollectTimeline(pet);
  fxEnsure(pet);
  for(const r of pet.daily_logs)
    ev.push({date:r.date||"",icon:FX_DAILY_ICON[r.kind]||"📌",group:"daily",
      title:`${r.kind}${r.value?"："+r.value+(r.unit||""):""}`,meta:r.note||"",tab:"daily"});
  for(const r of pet.purchases)
    ev.push({date:r.date||"",icon:"🛒",group:"daily",title:`购买：${r.name}`,
      meta:[r.amount,r.cost?"花费 "+r.cost+" 元":"",r.note].filter(Boolean).join(" · "),tab:"daily"});
  if(pet.deceased_date)
    ev.push({date:pet.deceased_date,icon:"🕯️",group:"daily",title:`${pet.name}离世`,
      meta:pet.memorial_note||"",tab:"basic"});
  ev.sort((a,b)=>(b.date||"").localeCompare(a.date||""));
  return ev;
};

/* ---------- 1.3.23 主页露出全部实用入口（复用现有功能，不改数据） ---------- */
async function fxPickPet(title){
  if(!db.pets.length){toast("还没有宠物档案，先点右上角“添加”建档",4200);return null;}
  if(db.pets.length===1)return db.pets[0];
  const id=await showChoiceModal({title:title||"选哪只宠物？",
    choices:db.pets.map(p=>({label:`${p.name}${[p.species,p.breed].filter(Boolean).length?" · "+[p.species,p.breed].filter(Boolean).join(" · "):""}`,value:p.id}))});
  if(id===null||id===undefined)return null;
  return findPet(id);
}
/* 主页调用详情页功能：先建详情 DOM（隐藏），设当前宠物，完事回到主页状态并刷新 */
async function fxHomeWithPet(title,fn){
  const pet=await fxPickPet(title);
  if(!pet)return;
  ensureView("detail");ensureView("remind");
  currentPet=pet;fxEnsure(pet);
  try{await fn(pet);}
  finally{
    const dv=viewEl("detailView");
    if(!dv||dv.hidden){currentPet=null;loadPets();}
  }
}
let fxHomeSupplyItems=[];
function fxRenderHomeExtras(){
  const feed=viewEl("homeFeed");
  if(!feed||!db.pets.length)return;
  const reminders=collectReminders();
  const dueSoon=reminders.filter(r=>{const n=daysUntil(r.next_date);return n!==null&&n<=7;}).length;
  const photoCount=db.pets.reduce((s,p)=>s+(p.photos||[]).length,0);
  const stats=viewEl("homeStats");
  if(stats)stats.textContent=`🐾 ${db.pets.length} 只宠物 · 📷 ${photoCount} 张照片 · 🔔 ${dueSoon} 项提醒在 7 天内`;
  // 用品补货汇总：用品低库存 + 主粮快吃完，跨宠物汇总
  fxHomeSupplyItems=[];
  for(const p of db.pets){
    if(fxIsMemorial(p))continue;
    fxEnsure(p);
    for(const r of p.supplies){
      const st=fxSupplyState(r),stock=st.current,low=fxNum(r.low_threshold),days=st.days;
      if((low>0&&stock<=low)||(days!==null&&days<=7))
        fxHomeSupplyItems.push({pet:p,icon:"🧺",title:`${p.name} · ${r.name}`,
          sub:`剩 ${stock} ${r.unit||""}${days!==null?" · 约还能用 "+days+" 天":""}`,
          reminder:{pet:p,kind:"补货",tab:"daily",key:"supplies",recId:r.id,name:r.name,next_date:todayStr()}});
    }
    const fr=foodRunout(p);
    if(fr&&fr.daysLeft!==null&&fr.daysLeft<=14)
      fxHomeSupplyItems.push({pet:p,icon:"🍚",title:`${p.name} · ${p.food_name||"主粮"}`,
        sub:`约剩 ${fmtKg(fr.currentKg)} 公斤 · 还能吃 ${fr.daysLeft} 天`,
        reminder:{pet:p,kind:"粮库存",tab:"daily",key:"food",name:p.food_name||"主粮",next_date:fr.date}});
  }
  const supBox=viewEl("homeSupply");
  if(supBox){
    const hasSupplies=db.pets.some(p=>(p.supplies||[]).length);
    supBox.innerHTML=fxHomeSupplyItems.length
      ? fxHomeSupplyItems.map((it,i)=>`<div class="today-item" data-home-supply-open="${i}" role="button">
          <span class="t-icon">${it.icon}</span>
          <span class="t-main"><b>${esc(it.title)}</b><span>${esc(it.sub)}</span></span>
          <button type="button" class="supply-done" data-home-supply-done="${i}">补货</button></div>`).join("")
      : `<button type="button" class="today-item" id="homeSupplyAdd">
          <span class="t-icon">🧺</span>
          <span class="t-main"><b>${hasSupplies?"用品库存还好，没有快用完的":"还没记用品库存"}</b>
          <span>${hasSupplies?"点这里看用品库存":"猫砂、药品、零食记上数量，剩得少主页提醒补货"}</span></span>
          <span class="hs-go">›</span></button>`;
  }
  // 智能建议条数与前两条
  const smartText=viewEl("homeSmartText");
  if(smartText){
    const all=db.pets.filter(p=>!fxIsMemorial(p))
      .flatMap(p=>fxSmartSuggestions(p).map(s=>({pet:p,...s})));
    smartText.textContent=all.length
      ? `${all.length} 条建议：${all.slice(0,2).map(s=>s.title).join("；")}${all.length>2?"…":""}`
      : "记录挺齐的，暂时没有建议";
  }
}
const fxOrigLoadPets=loadPets;
loadPets=function(){fxOrigLoadPets();fxRenderHomeExtras();};

async function fxHomeDailyQuick(kind){
  const pet=await fxPickPet("记给哪只宠物？");
  if(!pet)return;
  fxEnsure(pet);
  const save=(label,apply)=>{
    apply(pet);pet.updated_at=nowIso();saveDb();remindersCache=null;loadPets();
    toast(`已给${pet.name}记：${label}`);
  };
  if(kind==="bath"){
    const ok=await showModal({title:`给${pet.name}记洗澡？`,text:"记今天洗澡，进成长时间轴。",okText:"记上"});
    if(ok===true)save("洗澡（今天）",p=>p.cares.push({id:uid(),kind:"洗澡",date:todayStr(),next_date:"",note:"主页快捷记录"}));
    return;
  }
  const cfg={
    feed:{title:"喂食",label:"喂了多少（克）",placeholder:"如 60",unit:"克",log:"喂食"},
    water:{title:"饮水",label:"喝了多少（毫升）",placeholder:"如 200",unit:"毫升",log:"饮水"},
    exercise:{title:"运动",label:"活动了多久（分钟）",placeholder:"如 30",unit:"分钟",log:"运动"},
    weight:{title:"称重",label:"体重（公斤）",placeholder:"如 4.5",unit:"公斤"},
    poop:{title:"排便",label:"情况",placeholder:"正常 / 拉稀 / 干硬",text:true}
  }[kind];
  if(!cfg)return;
  const v=await showModal({title:`给${pet.name}记${cfg.title}`,input:true,
    inputType:cfg.text?"text":"number",label:cfg.label,placeholder:cfg.placeholder,okText:"记上"});
  if(v===null||!String(v).trim())return;
  if(kind==="poop"){
    const state=String(v).trim();
    save(`排便：${state}`,p=>p.daily_logs.push({id:uid(),kind:"排便",date:todayStr(),value:state,unit:"",note:"主页快捷记录"}));
    return;
  }
  const n=Number(v);
  if(!(n>0)){toast("填一个大于 0 的数字");return;}
  if(kind==="weight"){
    if(n>300){toast("体重填 0 到 300 之间的公斤数");return;}
    save(`体重 ${n} 公斤`,p=>{p.weights.push({id:uid(),date:todayStr(),weight_kg:String(n),note:"主页快捷记录"});syncProfileWeight(p);});
    return;
  }
  save(`${cfg.log} ${n} ${cfg.unit}`,p=>p.daily_logs.push({id:uid(),kind:cfg.log,date:todayStr(),value:String(n),unit:cfg.unit,note:"主页快捷记录"}));
}

(function fxBindHome(){
  const emgTop=viewEl("homeEmergencyBtn");
  if(emgTop)emgTop.addEventListener("click",async()=>{
    const pet=await fxPickPet("看哪只的紧急医疗卡？");
    if(pet)openEmergencyCard(pet);
  });
  const sentence=viewEl("homeSentenceBtn");
  if(sentence)sentence.addEventListener("click",()=>fxHomeWithPet("记给哪只宠物？",()=>fxQuickFlow()));
  const daily=viewEl("homeDailyQuick");
  if(daily)daily.addEventListener("click",e=>{
    const b=e.target.closest("[data-home-daily]");
    if(b)fxHomeDailyQuick(b.dataset.homeDaily);
  });
  const cards=viewEl("homeCards");
  if(cards)cards.addEventListener("click",async e=>{
    const b=e.target.closest("[data-home-card]");
    if(!b)return;
    const kind=b.dataset.homeCard;
    if(kind==="timeline"){
      const pet=await fxPickPet("看哪只的时间轴？");
      if(pet)openPet(pet.id,"timeline");
      return;
    }
    if(kind==="medical"){
      await fxHomeWithPet("导出哪只的医疗档案？",()=>exportMedical());
      return;
    }
    if(kind==="emergency"){
      const pet=await fxPickPet("看哪只的紧急医疗卡？");
      if(pet)openEmergencyCard(pet);
      return;
    }
    const c=FX_CARDS.find(x=>x[0]===kind);
    if(!c)return;
    await fxHomeWithPet("生成哪只的卡片？",async pet=>{
      if((kind==="lost"||kind==="identity")&&!fxOwner(pet).phone){
        const ok=await showModal({title:"还没填主人电话",
          text:"卡片上没有联系电话，捡到的人联系不上你。先去填电话再导出？",
          okText:"先去填",cancelText:"照样导出"});
        if(ok===true){
          openPet(pet.id,"cards");
          setTimeout(()=>viewEl("fxOwnerForm")?.scrollIntoView({block:"center"}),80);
          return;
        }
        if(ok===null)return;
        await fxExportCard(c[0],c[2],true);
        return;
      }
      await fxExportCard(c[0],c[2]);
    });
  });
  const summary=viewEl("homeSummaryBtn");
  if(summary)summary.addEventListener("click",()=>fxHomeWithPet("总结哪只宠物？",()=>fxSummaryFlow()));
  const smart=viewEl("homeSmartBtn");
  if(smart)smart.addEventListener("click",()=>fxHomeWithPet("看哪只的智能建议？",()=>fxSmartFlow()));
  const supply=viewEl("homeSupply");
  if(supply)supply.addEventListener("click",async e=>{
    const done=e.target.closest("[data-home-supply-done]");
    if(done){
      const it=fxHomeSupplyItems[Number(done.dataset.homeSupplyDone)];
      if(!it)return;
      ensureView("remind");
      await completeReminder(it.reminder);
      loadPets();
      return;
    }
    const open=e.target.closest("[data-home-supply-open]");
    if(open){
      const it=fxHomeSupplyItems[Number(open.dataset.homeSupplyOpen)];
      if(it)openPet(it.pet.id,"daily");
      return;
    }
    if(e.target.closest("#homeSupplyAdd")){
      const pet=await fxPickPet("给哪只记用品库存？");
      if(!pet)return;
      openPet(pet.id,"daily");
      setTimeout(()=>viewEl("fxSupplyForm")?.scrollIntoView({block:"center"}),80);
    }
  });
})();
fxRenderHomeExtras();


/* ---------- 1.3.26 剩余漏项：来源性格 / 照片对比 / 食物行为 / 保险 / 走失状态 / 多种类适配 ---------- */
const FX_SPECIES={
 "猫":{icon:"🐱",breed:"如 田园猫 / 英短",vaccine:"如 猫三联 / 狂犬",deworm:"如 大宠爱 / 海乐妙",
   care:["洗澡","剪指甲","梳毛","清耳朵","其他"],daily:["喂食","饮水","排便","运动","成长事件","其他"],
   hint:"猫：疫苗看猫三联和狂犬，驱虫分体内外；具体周期听兽医的，软件只按你填的日期提醒。"},
 "狗":{icon:"🐶",breed:"如 拉布拉多 / 田园犬",vaccine:"如 狂犬 / 犬四联",deworm:"如 拜宠清 / 福来恩",
   care:["洗澡","剪指甲","梳毛","清耳朵","其他"],daily:["喂食","饮水","排便","运动","成长事件","其他"],
   hint:"狗：疫苗看狂犬和联苗，驱虫分体内外；具体周期听兽医的，软件只按你填的日期提醒。"},
 "兔子":{icon:"🐰",breed:"如 垂耳兔 / 侏儒兔",vaccine:"如 兔瘟（按兽医建议）",deworm:"如 体外驱虫 / 球虫检查（按兽医）",
   care:["梳毛","剪指甲","清耳朵","笼舍清洁","其他"],daily:["喂食","饮水","排便","运动","成长事件","其他"],
   hint:"兔子：重点记吃草饮水、排便和牙齿；疫苗驱虫项目和猫狗不一样，按兽医建议填，别套猫狗周期。"},
 "仓鼠":{icon:"🐹",breed:"如 金丝熊 / 三线",vaccine:"一般无常规疫苗，按兽医建议",deworm:"按兽医建议",
   care:["笼舍清洁","剪指甲","梳毛","其他"],daily:["喂食","饮水","排便","运动","成长事件","其他"],
   hint:"仓鼠：重点记体重、吃喝和笼舍清洁；一般没有猫狗那套疫苗驱虫，别硬填。"},
 "鸟":{icon:"🐦",breed:"如 虎皮鹦鹉 / 玄凤",vaccine:"按兽医建议",deworm:"如 体外驱虫（按兽医）",
   care:["笼舍清洁","修喙","剪指甲","洗澡","其他"],daily:["喂食","饮水","排便","运动","成长事件","其他"],
   hint:"鸟：重点记吃喝、粪便、羽毛和体重；用药驱虫对鸟敏感，先问兽医再记。"},
 "鱼":{icon:"🐠",breed:"如 金鱼 / 孔雀鱼",vaccine:"鱼一般不打疫苗",deworm:"如 水质处理 / 药浴（按情况）",
   care:["换水","测水质","清过滤","清缸","其他"],daily:["喂食","水质","换水","成长事件","其他"],
   hint:"鱼：重点记水质、换水和喂食；疫苗驱虫那套不适用，相关记录可记水质处理和药浴。"},
 "其他":{icon:"🐾",breed:"品种 / 类型",vaccine:"疫苗名（按兽医建议）",deworm:"驱虫药（按兽医建议）",
   care:["洗澡","剪指甲","梳毛","清洁","其他"],daily:["喂食","饮水","排便","运动","成长事件","其他"],
   hint:"其他宠物：记录项目按它自己的习性填，疫苗驱虫周期听兽医的。"}
};
function fxSpeciesTpl(p){return FX_SPECIES[p?.species]||FX_SPECIES["其他"];}
function fxApplySpeciesTemplate(){
  if(!currentPet)return;
  const t=fxSpeciesTpl(currentPet);
  const setPh=(sel,ph)=>{const el=document.querySelector(sel);if(el)el.placeholder=ph;};
  setPh("#pf-breed",t.breed);
  setPh('#vaccineForm input[name="name"]',t.vaccine);
  setPh('#dewormForm input[name="name"]',t.deworm);
  const careSel=document.querySelector('#careForm select[name="kind"]');
  if(careSel){const cur=careSel.value;careSel.innerHTML=t.care.map(k=>`<option>${k}</option>`).join("");
    if(t.care.includes(cur))careSel.value=cur;}
  const dailySel=document.querySelector('#fxDailyForm select[name="kind"]');
  if(dailySel){const cur=dailySel.value;dailySel.innerHTML=t.daily.map(k=>`<option>${k}</option>`).join("");
    if(t.daily.includes(cur))dailySel.value=cur;}
  let hint=viewEl("fxSpeciesHint");
  const health=document.querySelector('[data-panel="health"]');
  if(health&&!hint){hint=document.createElement("p");hint.className="hint";hint.id="fxSpeciesHint";
    health.insertBefore(hint,health.children[1]||null);}
  if(hint)hint.textContent=`${t.icon} ${currentPet.species||"宠物"}的记录提示：${t.hint}`;
}
function fxActiveLost(p){return (p.lost_events||[]).find(r=>r.status==="走失中")||null;}
function fxMaskPolicy(no){const s=String(no||"").trim();return s?(s.length<=4?"****":"****"+s.slice(-4)):"";}
function fxRenderExtra(){
  if(!currentPet)return;fxEnsure(currentPet);
  // 食物记录
  const foodBox=viewEl("fxFoodLogList");
  if(foodBox){
    const list=currentPet.food_logs.slice().sort((a,b)=>String(b.date).localeCompare(String(a.date)));
    foodBox.innerHTML=list.length?list.map(r=>recHtml({id:r.id,note:r.note},
      `${r.status==="当前在吃"?"🥣 当前：":"🍽️ "}${[r.brand,r.product].filter(Boolean).join(" ")||"未填品牌"}`,
      [fmtDate(r.date),r.ingredients?"成分："+r.ingredients:"",r.change_reason?"换粮原因："+r.change_reason:"",
       r.reaction?"不适反应："+r.reaction:"",r.status].filter(Boolean).join(" · "),
      "data-del-fxfood")).join("")
      :`<p class="hint">暂无食物记录。记下品牌、成分，换粮和不适反应以后查得到。</p>`;
    bindDelete("data-del-fxfood","food_logs",fxRenderExtra,"食物记录");
  }
  // 行为 / 训练
  const behBox=viewEl("fxBehaviorList");
  if(behBox){
    const list=currentPet.behavior_logs.slice().sort((a,b)=>String(b.date).localeCompare(String(a.date))).slice(0,60);
    behBox.innerHTML=list.length?list.map(r=>recHtml({id:r.id,note:r.note},
      `${r.kind==="训练"?"🎯 训练":"🐾 行为"}：${r.item}`,
      [fmtDate(r.date),r.progress].filter(Boolean).join(" · "),"data-del-fxbehavior")).join("")
      :`<p class="hint">暂无行为记录。乱叫、咬人、学握手，记下来看变化。</p>`;
    bindDelete("data-del-fxbehavior","behavior_logs",fxRenderExtra,"行为记录");
  }
  // 保险
  const insBox=viewEl("fxInsuranceList");
  if(insBox){
    const list=currentPet.insurances.slice().sort((a,b)=>String(a.end_date||"9999").localeCompare(String(b.end_date||"9999")));
    insBox.innerHTML=list.length?list.map(r=>{
      const n=r.end_date?daysUntil(r.end_date):null;
      return recHtml({id:r.id,note:r.note},
        `🛡️ ${[r.company,r.product].filter(Boolean).join(" ")||"宠物保险"}`,
        [r.policy_no?"保单号 "+fxMaskPolicy(r.policy_no):"",
         r.start_date||r.end_date?`保障 ${r.start_date?fmtDate(r.start_date):"?"} 至 ${r.end_date?fmtDate(r.end_date):"?"}`:"",
         n!==null?(n<0?`已过期 ${-n} 天`:`还有 ${n} 天到期`):"",
         r.premium?"保费 "+r.premium+" 元":"",r.coverage?"保障："+r.coverage:"",
         `提前 ${Number(r.remind_days)||30} 天提醒续保`].filter(Boolean).join(" · "),
        "data-del-fxinsurance");
    }).join(""):`<p class="hint">暂无保险。买了宠物保险把保单记这里，到期前提醒续保。</p>`;
    bindDelete("data-del-fxinsurance","insurances",fxRenderExtra,"保险");
    const sel=document.querySelector('#fxClaimForm select[name="insurance_id"]');
    if(sel){const cur=sel.value;
      sel.innerHTML=`<option value="">不关联保单</option>`+list.map(r=>
        `<option value="${r.id}">${esc([r.company,r.product].filter(Boolean).join(" ")||"宠物保险")}${r.end_date?"（至 "+esc(fmtDate(r.end_date))+"）":""}</option>`).join("");
      if([...sel.options].some(o=>o.value===cur))sel.value=cur;}
  }
  const claimBox=viewEl("fxClaimList");
  if(claimBox){
    const list=currentPet.claims.slice().sort((a,b)=>String(b.date).localeCompare(String(a.date)));
    const paid=list.reduce((s,r)=>s+fxNum(r.paid_amount),0);
    claimBox.innerHTML=(list.length?`<p class="hint">理赔共 ${list.length} 笔，已赔付累计 ${Math.round(paid*100)/100} 元。</p>`:"")
      +(list.length?list.map(r=>{
        const ins=currentPet.insurances.find(x=>x.id===Number(r.insurance_id));
        return recHtml({id:r.id,note:r.note},`理赔：${r.reason||"未填原因"}`,
          [fmtDate(r.date),ins?[ins.company,ins.product].filter(Boolean).join(" "):"",
           r.claim_amount?"申请 "+r.claim_amount+" 元":"",r.paid_amount?"已赔 "+r.paid_amount+" 元":"",
           r.status].filter(Boolean).join(" · "),"data-del-fxclaim");
      }).join(""):`<p class="hint">暂无理赔记录。</p>`);
    bindDelete("data-del-fxclaim","claims",fxRenderExtra,"理赔记录");
  }
  // 走失状态
  const lostBox=viewEl("fxLostList");
  if(lostBox){
    const list=currentPet.lost_events.slice().sort((a,b)=>String(b.lost_date).localeCompare(String(a.lost_date)));
    const active=fxActiveLost(currentPet);
    const banner=viewEl("fxLostBanner");
    if(banner)banner.innerHTML=active
      ?`<p class="warning">🚨 ${esc(currentPet.name)}走失中：${esc(fmtDate(active.lost_date))}${active.lost_place?" 在 "+esc(active.lost_place):""}走失，已走失 ${Math.max(0,daysSince(active.lost_date)||0)} 天。主页和提醒页都会标出来，寻回后在下面点“已寻回”。</p>`:"";
    lostBox.innerHTML=list.length?list.map(r=>recHtml({id:r.id,note:r.note},
      `${r.status==="走失中"?"🚨 走失中":r.status==="已寻回"?"✅ 已寻回":"💛 "+r.status}`,
      [`走失 ${fmtDate(r.lost_date)}`,r.lost_place?"地点："+r.lost_place:"",
       r.found_date?"寻回 "+fmtDate(r.found_date):"",r.found_place?"寻回地点："+r.found_place:""]
        .filter(Boolean).join(" · "),"data-del-fxlost")).join("")
      :`<p class="hint">没有走失记录，但愿永远用不上。真走失了先在这里记状态，再生成走失卡。</p>`;
    bindDelete("data-del-fxlost","lost_events",fxRenderExtra,"走失记录");
    lostBox.querySelectorAll(".rec").forEach((el,i)=>{
      const r=list[i];if(!r||r.status!=="走失中")return;
      const btn=document.createElement("button");btn.type="button";btn.textContent="✅ 已寻回";
      btn.addEventListener("click",async()=>{
        const place=await showModal({title:"找回来了！",text:`${currentPet.name}在哪找回的？可空。`,
          input:true,label:"寻回地点",okText:"记为已寻回",allowEmpty:true});
        if(place===null)return;
        r.status="已寻回";r.found_date=todayStr();r.found_place=(place||"").trim();
        currentPet.updated_at=nowIso();saveDb();remindersCache=null;fxRenderExtra();
        toast(`${currentPet.name}已寻回，虚惊一场`);
      });
      el.appendChild(btn);
    });
  }
  fxRenderCompare();
}
function fxInjectExtra(){
  // 日常页：食物 + 行为训练
  const daily=document.querySelector('[data-panel="daily"]');
  if(daily&&!viewEl("fxFoodLogForm")){
    const div=document.createElement("div");
    div.innerHTML=`
    <h2 style="margin-top:28px">🥣 食物品牌 / 换粮 / 不适反应</h2>
    <form id="fxFoodLogForm" class="grid">
      <label>品牌<input name="brand" placeholder="如 某品牌" required></label>
      <label>产品 / 口味<input name="product" placeholder="如 鸡肉味幼猫粮"></label>
      <label>开始吃日期<input name="date" type="date"></label>
      <label>状态<select name="status"><option>当前在吃</option><option>已换掉</option><option>试吃中</option></select></label>
      <label>主要成分<input name="ingredients" placeholder="如 鸡肉、鱼油；过敏成分记清楚"></label>
      <label>换粮原因<input name="change_reason" placeholder="如 长大了换成猫粮 / 不爱吃"></label>
      <label>不适反应<input name="reaction" placeholder="如 拉稀、呕吐、抓痒，没有就空着"></label>
      <label>备注<input name="note"></label>
      <button class="primary" type="submit">添加食物记录</button>
    </form>
    <div id="fxFoodLogList" class="rec-list"></div>
    <h2 style="margin-top:28px">🎯 行为记录 / 训练进度</h2>
    <form id="fxBehaviorForm" class="grid">
      <label>类型<select name="kind"><option>行为</option><option>训练</option></select></label>
      <label>事项<input name="item" placeholder="如 乱叫 / 咬手 / 学握手 / 定点排便" required></label>
      <label>日期<input name="date" type="date"></label>
      <label>进度 / 程度<select name="progress"><option value="">未填</option><option>刚开始</option><option>练习中</option><option>基本学会</option><option>已熟练</option><option>偶尔发生</option><option>经常发生</option><option>已改善</option></select></label>
      <label>备注<input name="note" placeholder="如 听到门铃就叫、奖励鸡肉干有效"></label>
      <button class="primary" type="submit">添加行为 / 训练记录</button>
    </form>
    <div id="fxBehaviorList" class="rec-list"></div>`;
    daily.appendChild(div);
    viewEl("fxFoodLogForm").addEventListener("submit",e=>{
      e.preventDefault();if(!currentPet)return;
      const d=formObj(e.currentTarget);
      if(!d.brand.trim()){toast("品牌不能为空");return;}
      fxEnsure(currentPet);
      if(d.status==="当前在吃"){
        for(const r of currentPet.food_logs)if(r.status==="当前在吃")r.status="已换掉";
        currentPet.food_name=[d.brand.trim(),(d.product||"").trim()].filter(Boolean).join(" ");
      }
      currentPet.food_logs.push({id:uid(),brand:d.brand.trim(),product:(d.product||"").trim(),
        date:d.date||todayStr(),status:d.status,ingredients:(d.ingredients||"").trim(),
        change_reason:(d.change_reason||"").trim(),reaction:(d.reaction||"").trim(),note:d.note||""});
      currentPet.updated_at=nowIso();saveDb();e.currentTarget.reset();fxRenderExtra();fillFoodForm();
      toast(d.reaction?"食物记录已添加，不适反应记下了":"食物记录已添加");
    });
    viewEl("fxBehaviorForm").addEventListener("submit",e=>{
      e.preventDefault();if(!currentPet)return;
      const d=formObj(e.currentTarget);
      if(!d.item.trim()){toast("事项不能为空");return;}
      fxEnsure(currentPet).behavior_logs.push({id:uid(),kind:d.kind,item:d.item.trim(),
        date:d.date||todayStr(),progress:d.progress||"",note:d.note||""});
      currentPet.updated_at=nowIso();saveDb();e.currentTarget.reset();fxRenderExtra();
      toast("行为 / 训练记录已添加");
    });
  }
  // 健康页：保险 + 理赔
  const health=document.querySelector('[data-panel="health"]');
  if(health&&!viewEl("fxInsuranceForm")){
    const div=document.createElement("div");
    div.innerHTML=`
    <h2 style="margin-top:28px">🛡️ 宠物保险（保单 / 续保提醒 / 理赔）</h2>
    <p class="hint">保单号只存在这台手机上，列表里打码显示，导出卡片和表格不带完整保单号；备份文件里有，备份别发给陌生人。</p>
    <form id="fxInsuranceForm" class="grid">
      <label>保险公司<input name="company" placeholder="如 某保险" required></label>
      <label>产品名<input name="product" placeholder="如 宠物医疗险"></label>
      <label>保单号<input name="policy_no" placeholder="只存本机，列表打码" autocomplete="off"></label>
      <label>保障开始<input name="start_date" type="date"></label>
      <label>保障结束（到期日）<input name="end_date" type="date"></label>
      <label>保费（元）<input name="premium" type="number" min="0" step="0.01"></label>
      <label>保障内容<input name="coverage" placeholder="如 门诊手术、保额、免赔额"></label>
      <label>提前几天提醒续保<input name="remind_days" type="number" min="1" max="180" step="1" value="30"></label>
      <label>备注<input name="note"></label>
      <button class="primary" type="submit">添加保单</button>
    </form>
    <div id="fxInsuranceList" class="rec-list"></div>
    <h2 style="margin-top:24px">理赔记录</h2>
    <form id="fxClaimForm" class="grid">
      <label>关联保单<select name="insurance_id"><option value="">不关联保单</option></select></label>
      <label>理赔日期<input name="date" type="date"></label>
      <label>理赔原因<input name="reason" placeholder="如 肠胃炎住院" required></label>
      <label>申请金额（元）<input name="claim_amount" type="number" min="0" step="0.01"></label>
      <label>已赔金额（元）<input name="paid_amount" type="number" min="0" step="0.01"></label>
      <label>状态<select name="status"><option>申请中</option><option>已赔付</option><option>部分赔付</option><option>被拒赔</option></select></label>
      <label>备注<input name="note"></label>
      <button class="primary" type="submit">添加理赔记录</button>
    </form>
    <div id="fxClaimList" class="rec-list"></div>`;
    health.appendChild(div);
    viewEl("fxInsuranceForm").addEventListener("submit",e=>{
      e.preventDefault();if(!currentPet)return;
      const d=formObj(e.currentTarget);
      if(!d.company.trim()){toast("保险公司不能为空");return;}
      if(d.start_date&&d.end_date&&d.end_date<d.start_date){toast("保障结束不能早于开始");return;}
      fxEnsure(currentPet).insurances.push({id:uid(),company:d.company.trim(),product:(d.product||"").trim(),
        policy_no:(d.policy_no||"").trim(),start_date:d.start_date||"",end_date:d.end_date||"",
        premium:d.premium||"",coverage:(d.coverage||"").trim(),
        remind_days:d.remind_days||"30",note:d.note||""});
      currentPet.updated_at=nowIso();saveDb();remindersCache=null;e.currentTarget.reset();
      const rd=e.currentTarget.elements.namedItem("remind_days");if(rd)rd.value="30";
      fxRenderExtra();toast("保单已添加，到期前会提醒续保");
    });
    viewEl("fxClaimForm").addEventListener("submit",e=>{
      e.preventDefault();if(!currentPet)return;
      const d=formObj(e.currentTarget);
      if(!d.reason.trim()){toast("理赔原因不能为空");return;}
      fxEnsure(currentPet).claims.push({id:uid(),insurance_id:d.insurance_id||"",date:d.date||todayStr(),
        reason:d.reason.trim(),claim_amount:d.claim_amount||"",paid_amount:d.paid_amount||"",
        status:d.status,note:d.note||""});
      currentPet.updated_at=nowIso();saveDb();e.currentTarget.reset();fxRenderExtra();
      toast("理赔记录已添加");
    });
  }
  // 档案页：走失状态
  if(!viewEl("fxLostCard")){
    const anchor=viewEl("fxCardsCard")||viewEl("petForm");
    if(anchor){
      const div=document.createElement("section");
      div.className="card";div.id="fxLostCard";
      div.innerHTML=`
      <h2 style="margin-top:0">🚨 走失 / 寻回状态</h2>
      <div id="fxLostBanner"></div>
      <p class="hint">真走失了先记状态，主页和提醒页会标红；再去上面实用卡片生成走失卡发出去。寻回后点“已寻回”。</p>
      <form id="fxLostForm" class="grid">
        <label>状态<select name="status"><option>走失中</option><option>已寻回</option><option>虚惊一场</option></select></label>
        <label>走失日期<input name="lost_date" type="date"></label>
        <label>走失地点<input name="lost_place" placeholder="如 小区南门 / 村口"></label>
        <label>寻回日期<input name="found_date" type="date"></label>
        <label>寻回地点<input name="found_place"></label>
        <label>备注<input name="note" placeholder="如 脖子上有红项圈、怕生别追"></label>
        <button class="primary" type="submit">添加走失记录</button>
      </form>
      <div id="fxLostList" class="rec-list"></div>`;
      (viewEl("cardsPanelBody")||anchor.parentNode).appendChild(div);
      viewEl("fxLostForm").addEventListener("submit",async e=>{
        e.preventDefault();if(!currentPet)return;
        const d=formObj(e.currentTarget);
        fxEnsure(currentPet);
        if(d.status==="走失中"&&fxActiveLost(currentPet)){
          toast("已经有一条走失中记录，先把它记为已寻回");return;}
        if(d.status!=="走失中"&&!d.found_date)d.found_date=todayStr();
        currentPet.lost_events.push({id:uid(),status:d.status,lost_date:d.lost_date||todayStr(),
          lost_place:(d.lost_place||"").trim(),found_date:d.found_date||"",
          found_place:(d.found_place||"").trim(),note:d.note||""});
        currentPet.updated_at=nowIso();saveDb();remindersCache=null;e.currentTarget.reset();fxRenderExtra();
        toast(d.status==="走失中"?"已记为走失中，去生成走失卡发出去":"走失记录已添加");
      });
    }
  }
  // 照片页：阶段对比
  const photos=document.querySelector('[data-panel="photos"]');
  if(photos&&!viewEl("fxCompareCard")){
    const div=document.createElement("div");
    div.id="fxCompareCard";
    div.innerHTML=`
    <h2 style="margin-top:24px">🖼️ 不同阶段照片对比</h2>
    <p class="hint">选两张并排看，刚到家和现在、治疗前和治疗后，一眼看出变化。</p>
    <div class="grid">
      <label>第一张<select id="fxCompareA"></select></label>
      <label>第二张<select id="fxCompareB"></select></label>
    </div>
    <div class="form-actions">
      <button type="button" id="fxCompareEarliest">最早 vs 最新</button>
      <button type="button" id="fxCompareSwap">左右交换</button>
    </div>
    <div id="fxCompareView"></div>`;
    const list=viewEl("photoList");
    if(list)photos.insertBefore(div,list);else photos.appendChild(div);
    viewEl("fxCompareA").addEventListener("change",fxRenderCompare);
    viewEl("fxCompareB").addEventListener("change",fxRenderCompare);
    viewEl("fxCompareSwap").addEventListener("click",()=>{
      const a=viewEl("fxCompareA"),b=viewEl("fxCompareB");
      [a.value,b.value]=[b.value,a.value];fxRenderCompare();});
    viewEl("fxCompareEarliest").addEventListener("click",()=>{
      const ph=fxComparePhotos();if(ph.length<2){toast("至少要有两张照片才能对比");return;}
      viewEl("fxCompareA").value=String(ph[0].id);
      viewEl("fxCompareB").value=String(ph[ph.length-1].id);fxRenderCompare();});
  }
}
function fxComparePhotos(){
  if(!currentPet)return[];
  return (currentPet.photos||[]).filter(a=>a.data_url)
    .slice().sort((a,b)=>String(a.created_at||"").localeCompare(String(b.created_at||"")));
}
function fxRenderCompare(){
  const view=viewEl("fxCompareView");if(!view||!currentPet)return;
  const ph=fxComparePhotos();
  const selA=viewEl("fxCompareA"),selB=viewEl("fxCompareB");
  if(!selA||!selB)return;
  const opts=ph.map(a=>`<option value="${a.id}">${esc(fmt(a.created_at))} · ${esc(a.category||"日常")}${a.note?" · "+esc(a.note):""}</option>`).join("");
  const keep=(sel,fallback)=>{const cur=sel.value;sel.innerHTML=opts;
    sel.value=ph.some(a=>String(a.id)===cur)?cur:(fallback?String(fallback.id):"");};
  keep(selA,ph[0]);keep(selB,ph[ph.length-1]);
  if(ph.length<2){view.innerHTML=`<p class="hint">照片还不够两张，拍几张再来对比它长大了多少。</p>`;return;}
  const a=ph.find(x=>String(x.id)===selA.value)||ph[0];
  const b=ph.find(x=>String(x.id)===selB.value)||ph[ph.length-1];
  const days=Math.abs(Math.round((new Date(String(b.created_at||"").slice(0,10)+"T00:00:00")
    -new Date(String(a.created_at||"").slice(0,10)+"T00:00:00"))/86400000));
  const fig=x=>`<figure style="margin:0;flex:1;min-width:0">
    <img src="${x.data_url}" alt="" style="width:100%;aspect-ratio:1;object-fit:cover;border-radius:14px">
    <figcaption class="hint" style="text-align:center">${esc(fmt(x.created_at))}<br>${esc(x.category||"日常")}${x.note?" · "+esc(x.note):""}${tlAgeAt(currentPet,String(x.created_at||"").slice(0,10))?"<br>当时 "+esc(tlAgeAt(currentPet,String(x.created_at||"").slice(0,10))):""}</figcaption></figure>`;
  view.innerHTML=`<p class="hint" style="text-align:center">两张相隔 ${isNaN(days)?"?":days} 天</p>
    <div style="display:flex;gap:10px">${fig(a)}${fig(b)}</div>`;
}
/* 挂接：注入 / 渲染 / 提醒 / 时间轴 / 主页入口 */
const fx1326OrigEnsureView=ensureView;
ensureView=function(name){fx1326OrigEnsureView(name);if(name==="detail")fxInjectExtra();};
const fx1326OrigSwitchTab=switchTab;
switchTab=function(name){fx1326OrigSwitchTab(name);if(currentPet){fxApplySpeciesTemplate();fxRenderExtra();}};
const fx1326OrigFillForm=fillForm;
fillForm=function(p){fx1326OrigFillForm(p);fxInjectExtra();fxApplySpeciesTemplate();fxRenderExtra();};
const fx1326OrigRenderPhotos=renderPhotos;
renderPhotos=function(){fx1326OrigRenderPhotos();fxRenderCompare();};
const fx1326OrigCollectReminders=collectReminders;
collectReminders=function(){
  const base=fx1326OrigCollectReminders();
  const extra=[];
  for(const p of db.pets){
    if(fxIsMemorial(p))continue;fxEnsure(p);
    for(const r of p.insurances){
      if(!r.end_date)continue;
      const n=daysUntil(r.end_date),remind=Number(r.remind_days)||30;
      if(n!==null&&n<=remind)
        extra.push({pet:p,kind:"保险续保",tab:"health",key:"insurances",recId:r.id,
          name:`${[r.company,r.product].filter(Boolean).join(" ")||"宠物保险"}${n<0?"已过期 "+(-n)+" 天":"还有 "+n+" 天到期"}，记得续保`,
          next_date:r.end_date});
    }
    const lost=fxActiveLost(p);
    if(lost)extra.push({pet:p,kind:"走失中",tab:"basic",key:"lost_events",recId:lost.id,
      name:`${p.name}走失中${lost.lost_place?"（"+lost.lost_place+"）":""}，已走失 ${Math.max(0,daysSince(lost.lost_date)||0)} 天，寻回后点完成`,
      next_date:todayStr()});
  }
  return base.concat(extra).sort((a,b)=>a.next_date.localeCompare(b.next_date));
};
const fx1326OrigCompleteReminder=completeReminder;
completeReminder=async function(r){
  const p=r.pet;fxEnsure(p);
  if(r.key==="insurances"){
    const rec=p.insurances.find(x=>x.id===r.recId);if(!rec)return;
    const v=await showModal({title:"续保了？",text:`${[rec.company,rec.product].filter(Boolean).join(" ")}原到期 ${fmtDate(rec.end_date)}。填续保后的新到期日。`,
      input:true,inputType:"date",label:"新到期日",okText:"保存续保"});
    if(v===null)return;
    if(!v||v<=todayStr()){toast("新到期日要晚于今天");return;}
    rec.start_date=todayStr();rec.end_date=v;
    p.updated_at=nowIso();saveDb();remindersCache=null;loadReminders();
    if(currentPet===p)fxRenderExtra();
    toast(`已续保，新到期日 ${fmtDate(v)}`);
    return;
  }
  if(r.key==="lost_events"){
    const rec=p.lost_events.find(x=>x.id===r.recId);if(!rec)return;
    const place=await showModal({title:"找回来了！",text:`${p.name}在哪找回的？可空。`,
      input:true,label:"寻回地点",okText:"记为已寻回",allowEmpty:true});
    if(place===null)return;
    rec.status="已寻回";rec.found_date=todayStr();rec.found_place=(place||"").trim();
    p.updated_at=nowIso();saveDb();remindersCache=null;loadReminders();loadPets();
    if(currentPet===p)fxRenderExtra();
    toast(`${p.name}已寻回，虚惊一场`);
    return;
  }
  return fx1326OrigCompleteReminder(r);
};
const fx1326OrigCollectTimeline=collectTimeline;
collectTimeline=function(pet){
  const ev=fx1326OrigCollectTimeline(pet);fxEnsure(pet);
  if(pet.adopt_date)ev.push({date:pet.adopt_date,icon:"🏠",group:"daily",
    title:`${pet.name}到家`,meta:[pet.adopt_source,pet.adopt_source_detail].filter(Boolean).join(" · "),tab:"basic"});
  for(const r of pet.food_logs)ev.push({date:r.date||"",icon:"🥣",group:"daily",
    title:`食物：${[r.brand,r.product].filter(Boolean).join(" ")}`,
    meta:[r.change_reason?"换粮："+r.change_reason:"",r.reaction?"不适："+r.reaction:"",r.note].filter(Boolean).join(" · "),tab:"daily"});
  for(const r of pet.behavior_logs)ev.push({date:r.date||"",icon:r.kind==="训练"?"🎯":"🐾",group:"daily",
    title:`${r.kind}：${r.item}`,meta:[r.progress,r.note].filter(Boolean).join(" · "),tab:"daily"});
  for(const r of pet.insurances)if(r.start_date)ev.push({date:r.start_date,icon:"🛡️",group:"health",
    title:`投保：${[r.company,r.product].filter(Boolean).join(" ")}`,
    meta:r.end_date?"保障至 "+fmtDate(r.end_date):"",tab:"health"});
  for(const r of pet.claims)ev.push({date:r.date||"",icon:"🧾",group:"health",
    title:`保险理赔：${r.reason||""}`,
    meta:[r.paid_amount?"已赔 "+r.paid_amount+" 元":"",r.status,r.note].filter(Boolean).join(" · "),tab:"health"});
  for(const r of pet.lost_events){
    ev.push({date:r.lost_date||"",icon:"🚨",group:"daily",title:`${pet.name}走失`,
      meta:[r.lost_place,r.note].filter(Boolean).join(" · "),tab:"basic"});
    if(r.found_date)ev.push({date:r.found_date,icon:"✅",group:"daily",title:`${pet.name}寻回`,
      meta:r.found_place||"",tab:"basic"});
  }
  ev.sort((a,b)=>(b.date||"").localeCompare(a.date||""));
  return ev;
};
const fx1326OrigLoadPets=loadPets;
loadPets=function(){
  fx1326OrigLoadPets();
  const feed=viewEl("homeFeed");if(!feed)return;
  let banner=viewEl("homeLostBanner");
  const lostPets=db.pets.filter(p=>fxActiveLost(p));
  if(!lostPets.length){if(banner)banner.remove();return;}
  if(!banner){banner=document.createElement("button");banner.type="button";
    banner.id="homeLostBanner";banner.className="emergency-top";
    feed.parentNode.insertBefore(banner,feed);
    banner.addEventListener("click",()=>{
      const p=db.pets.find(x=>fxActiveLost(x));if(p)openPet(p.id,"basic");});}
  banner.innerHTML=`<span class="e-icon">🚨</span><span class="e-text"><b>${lostPets.map(p=>esc(p.name)).join("、")}走失中</b><small>点这里看走失记录、生成走失卡，寻回后记为已寻回</small></span><span class="hs-go">›</span>`;
};
(function fx1326BindHome(){
  const cards=viewEl("homeCards");if(!cards)return;
  cards.addEventListener("click",async e=>{
    const b=e.target.closest("[data-home-card]");if(!b)return;
    const kind=b.dataset.homeCard;
    if(kind==="insurance"){
      const pet=await fxPickPet("看哪只的保险？");if(!pet)return;
      openPet(pet.id,"health");
      setTimeout(()=>viewEl("fxInsuranceForm")?.scrollIntoView({block:"center"}),80);
    }else if(kind==="loststatus"){
      const pet=await fxPickPet("记哪只的走失状态？");if(!pet)return;
      openPet(pet.id,"cards");
      setTimeout(()=>viewEl("fxLostCard")?.scrollIntoView({block:"center"}),80);
    }else if(kind==="compare"){
      const pet=await fxPickPet("对比哪只的照片？");if(!pet)return;
      openPet(pet.id,"photos");
      setTimeout(()=>viewEl("fxCompareCard")?.scrollIntoView({block:"center"}),80);
    }else if(kind==="foodbehavior"){
      const pet=await fxPickPet("记哪只的食物与行为？");if(!pet)return;
      openPet(pet.id,"daily");
      setTimeout(()=>viewEl("fxFoodLogForm")?.scrollIntoView({block:"center"}),80);
    }
  });
})();

/* 时间流速自动刷新（1.3.36）：软件开着跨零点、切后台隔天回来、系统时间被改，
   年龄/倒计时/粮与用品扣减/提醒到期/疗程天数/保险/纪念日全部按新日期重算重画，
   不靠手动刷新。正在打字或弹窗开着时不打断，延后到空闲再刷。 */
let fxLastSeenDate=todayStr(), fxTimeRefreshPending=false;
function fxTimeFlowRefresh(){
  remindersCache=null;daysCache.clear();homeFeedKey="";
  const modal=document.getElementById("modalMask");
  const ae=document.activeElement;
  const typing=ae&&["INPUT","TEXTAREA","SELECT"].includes(ae.tagName);
  if((modal&&!modal.hidden)||typing){fxTimeRefreshPending=true;return;}
  fxTimeRefreshPending=false;
  const dv=viewEl("detailView");
  if(dv&&!dv.hidden&&currentPet){
    if(profileDirty()){fxTimeRefreshPending=true;return;}
    const tab=currentDetailTab;
    fillForm(currentPet);switchTab(tab);
  }else{
    const rv=viewEl("remindView"),sv=viewEl("syncView"),gv=viewEl("settingsView");
    if(rv&&!rv.hidden){loadReminders();renderNotify();}
    else if(sv&&!sv.hidden){renderSync();renderPreImport();}
    else if(gv&&!gv.hidden)renderSettings();
    else loadPets();
  }
  scheduleNotifications();
}
function fxCheckDateRollover(){
  if(todayStr()!==fxLastSeenDate){fxLastSeenDate=todayStr();fxTimeFlowRefresh();}
  else if(fxTimeRefreshPending)fxTimeFlowRefresh();
}
setInterval(fxCheckDateRollover,30000);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)fxCheckDateRollover();});
window.addEventListener("focus",fxCheckDateRollover);
window.addEventListener("pageshow",fxCheckDateRollover);
// 零点刚过就刷，不等30秒轮询
(function fxMidnightTimer(){
  const now=new Date();const next=new Date(now.getFullYear(),now.getMonth(),now.getDate()+1,0,0,2);
  setTimeout(()=>{fxCheckDateRollover();fxMidnightTimer();},Math.max(1000,next-now));
})();

/* ---------- 1.3.40 实用小功能：今日概览 / 遛狗计时 / 花费统计 / 证件到期 ----------
   全本地：计时开始时间存档案，关掉应用回来接着算；证件到期进提醒页和系统通知。 */
function fx1340Money(n){return (Math.round(n*100)/100).toLocaleString("zh-CN");}
function fx1340Expenses(p){
  fxEnsure(p);const items=[];
  const add=(cat,date,cost)=>{const n=fxNum(cost);if(n>0&&/^\d{4}-\d{2}/.test(date||""))items.push({cat,date:String(date).slice(0,10),cost:n});};
  for(const r of p.visits)add("就诊",r.date,r.cost);
  for(const r of p.surgeries||[])add("手术",r.date,r.cost);
  for(const c of p.illnesses)for(const v of c.visits||[])add("疗程复诊",v.date,v.cost);
  for(const r of p.purchases)add("用品购买",r.date,r.cost);
  for(const r of p.insurances||[])add("保险保费",r.start_date,r.premium);
  return items.sort((a,b)=>b.date.localeCompare(a.date));
}
function fx1340ExpenseHtml(p){
  const items=fx1340Expenses(p),today=todayStr(),ym=today.slice(0,7),y=today.slice(0,4);
  const sum=f=>items.filter(f).reduce((s,r)=>s+r.cost,0);
  const cats={};for(const r of items)cats[r.cat]=(cats[r.cat]||0)+r.cost;
  const months=[];const d=new Date(today+"T00:00:00");
  for(let i=5;i>=0;i--){const m=new Date(d.getFullYear(),d.getMonth()-i,1);
    const key=m.getFullYear()+"-"+String(m.getMonth()+1).padStart(2,"0");
    months.push({key,label:(m.getMonth()+1)+"月",total:sum(r=>r.date.slice(0,7)===key)});}
  const max=Math.max(1,...months.map(m=>m.total));
  return `<div class="fx-stat-grid">
    <div class="fx-stat"><b>${fx1340Money(sum(r=>r.date.slice(0,7)===ym))} 元</b><span>本月花费</span></div>
    <div class="fx-stat"><b>${fx1340Money(sum(r=>r.date.slice(0,4)===y))} 元</b><span>今年花费</span></div>
    <div class="fx-stat"><b>${fx1340Money(sum(()=>true))} 元</b><span>累计 ${items.length} 笔</span></div></div>
  ${items.length?months.map(m=>`<div class="fx-bar-row"><span>${m.key}</span><span class="fx-bar"><i style="width:${Math.round(m.total/max*100)}%"></i></span><span>${fx1340Money(m.total)} 元</span></div>`).join("")
    +`<p class="hint">${Object.entries(cats).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`${k} ${fx1340Money(v)} 元`).join(" · ")}</p>`
    :`<p class="hint">还没有带金额的记录。就诊、手术、用品购买、保险保费填了花费，这里自动汇总。</p>`}`;
}
function fx1340TodayHtml(p){
  fxEnsure(p);const today=todayStr(),logs=p.daily_logs.filter(r=>r.date===today);
  const chip=(icon,label,txt)=>`<span>${icon} ${label} ${txt}</span>`;
  const cnt=k=>logs.filter(r=>r.kind===k).length;
  const sum=k=>logs.filter(r=>r.kind===k).reduce((s,r)=>s+fxNum(r.value),0);
  const parts=[
    chip("🍚","喂食",cnt("喂食")?cnt("喂食")+" 次"+(sum("喂食")?" · "+sum("喂食")+" 克":""):"未记"),
    chip("💧","饮水",cnt("饮水")?cnt("饮水")+" 次"+(sum("饮水")?" · "+sum("饮水")+" 毫升":""):"未记"),
    chip("💩","排便",cnt("排便")?cnt("排便")+" 次":"未记"),
    chip("🐾","运动",cnt("运动")?cnt("运动")+" 次"+(sum("运动")?" · "+sum("运动")+" 分钟":""):"未记")];
  if(p.cares.some(r=>r.date===today&&r.kind==="洗澡"))parts.push(chip("🛁","洗澡","已记"));
  const w=p.weights.filter(r=>r.date===today).pop();
  if(w)parts.push(chip("⚖️","称重",w.weight_kg+" 公斤"));
  return `<div class="fx-today">${parts.join("")}</div>`;
}
let fx1340TimerInt=null;
function fx1340WalkText(p){
  const t=p&&p.walk_timer&&p.walk_timer.started_at;
  if(!t)return "还没开始";
  const sec=Math.max(0,Math.floor((Date.now()-new Date(t).getTime())/1000));
  const h=Math.floor(sec/3600),m=Math.floor(sec%3600/60),s2=sec%60;
  return (h?h+" 小时 ":"")+m+" 分 "+String(s2).padStart(2,"0")+" 秒";
}
function fx1340Render(){
  if(!currentPet)return;fxEnsure(currentPet);
  const today=viewEl("fx1340Today");if(today)today.innerHTML=fx1340TodayHtml(currentPet);
  const exp=viewEl("fx1340Expense");if(exp)exp.innerHTML=fx1340ExpenseHtml(currentPet);
  const doc=viewEl("fx1340DocList");
  if(doc){
    const list=currentPet.documents.slice().sort((a,b)=>String(a.expiry_date||"9999").localeCompare(String(b.expiry_date||"9999")));
    doc.innerHTML=list.length?list.map(r=>{
      const n=r.expiry_date?daysUntil(r.expiry_date):null;
      const badge=n===null?"":n<0?` · ⚠️ 已过期 ${-n} 天`:n===0?" · ⚠️ 今天到期":` · 还有 ${n} 天到期`;
      return recHtml({id:r.id,note:r.note},`🪪 ${r.name}`,
        [r.expiry_date?"到期 "+fmtDate(r.expiry_date)+badge:"未填到期日","提前 "+(Number(r.remind_days)||30)+" 天提醒"].join(" · "),
        "data-del-fx1340doc");
    }).join(""):`<p class="hint">暂无证件。免疫证、登记证、检疫证明等填上到期日，到期前自动进提醒页。</p>`;
    bindDelete("data-del-fx1340doc","documents",fx1340Render,"证件");
  }
  const walk=viewEl("fx1340WalkTime"),btn=viewEl("fx1340WalkBtn");
  const running=!!(currentPet.walk_timer&&currentPet.walk_timer.started_at);
  if(walk)walk.textContent=fx1340WalkText(currentPet);
  if(btn)btn.textContent=running?"结束并记运动":"开始遛狗 / 运动计时";
  const cancel=viewEl("fx1340WalkCancel");if(cancel)cancel.hidden=!running;
  clearInterval(fx1340TimerInt);
  if(running)fx1340TimerInt=setInterval(()=>{
    const el=viewEl("fx1340WalkTime");
    if(el&&currentPet)el.textContent=fx1340WalkText(currentPet);
    else clearInterval(fx1340TimerInt);
  },1000);
}
function fx1340Inject(){
  const daily=document.querySelector('[data-panel="daily"]');
  if(daily&&!viewEl("fx1340Daily")){
    const div=document.createElement("div");div.id="fx1340Daily";
    div.innerHTML=`<h2 style="margin-top:28px">☀️ 今日打卡概览</h2><div id="fx1340Today"></div>
    <h2 style="margin-top:28px">🦮 遛狗 / 运动计时</h2>
    <p class="hint">点开始就计时，关掉应用回来也接着算；结束自动记一条运动记录（分钟）。</p>
    <div class="fx-timer" id="fx1340WalkTime">还没开始</div>
    <div class="form-actions"><button type="button" class="primary" id="fx1340WalkBtn">开始遛狗 / 运动计时</button>
    <button type="button" id="fx1340WalkCancel" hidden>取消计时（不记录）</button></div>`;
    daily.insertBefore(div,daily.firstChild);
    viewEl("fx1340WalkBtn").addEventListener("click",()=>{
      if(!currentPet)return;fxEnsure(currentPet);
      if(currentPet.walk_timer&&currentPet.walk_timer.started_at){
        const mins=Math.max(1,Math.round((Date.now()-new Date(currentPet.walk_timer.started_at).getTime())/60000));
        currentPet.daily_logs.push({id:uid(),kind:"运动",date:todayStr(),value:String(mins),unit:"分钟",note:"遛狗计时"});
        currentPet.walk_timer=null;currentPet.updated_at=nowIso();saveDb();remindersCache=null;
        fx1340Render();fxRenderDailyExtra();toast(`已记运动 ${mins} 分钟`);
      }else{
        currentPet.walk_timer={started_at:nowIso()};currentPet.updated_at=nowIso();saveDb();
        fx1340Render();toast("开始计时，遛完回来点结束");
      }
    });
    viewEl("fx1340WalkCancel").addEventListener("click",()=>{
      if(!currentPet)return;currentPet.walk_timer=null;saveDb();fx1340Render();toast("计时已取消");
    });
  }
  const cards=document.querySelector('[data-panel="cards"]');
  if(cards&&!viewEl("fx1340Cards")){
    const div=document.createElement("div");div.id="fx1340Cards";div.className="card";
    div.innerHTML=`<h2 style="margin-top:0">💰 花费统计</h2><div id="fx1340Expense"></div>
    <h2 style="margin-top:28px">🪪 证件到期提醒</h2>
    <form id="fx1340DocForm" class="grid">
      <label>证件名<input name="name" placeholder="如 免疫证 / 登记证 / 检疫证明" required></label>
      <label>到期日期<input name="expiry_date" type="date" required></label>
      <label>提前几天提醒<input name="remind_days" type="number" min="0" step="1" placeholder="默认 30"></label>
      <label>备注<input name="note" placeholder="如 办证地点、编号后四位"></label>
      <button class="primary" type="submit">添加证件</button>
    </form>
    <div id="fx1340DocList" class="rec-list"></div>`;
    cards.appendChild(div);
    viewEl("fx1340DocForm").addEventListener("submit",e=>{
      e.preventDefault();if(!currentPet)return;
      const d=formObj(e.currentTarget);
      if(!d.name.trim()){toast("证件名不能为空");return;}
      if(!d.expiry_date){toast("填到期日期");return;}
      fxEnsure(currentPet).documents.push({id:uid(),name:d.name.trim(),expiry_date:d.expiry_date,
        remind_days:d.remind_days||"30",note:d.note||""});
      currentPet.updated_at=nowIso();saveDb();remindersCache=null;e.currentTarget.reset();
      fx1340Render();scheduleNotifications();toast("证件已添加，到期前会提醒");
    });
  }
}
const fx1340OrigEnsureView=ensureView;
ensureView=function(name){fx1340OrigEnsureView(name);if(name==="detail"){fx1340Inject();fx1340Render();}};
const fx1340OrigSwitchTab=switchTab;
switchTab=function(name){fx1340OrigSwitchTab(name);if(currentPet){fx1340Inject();fx1340Render();}};
const fx1340OrigFillForm=fillForm;
fillForm=function(p){fx1340OrigFillForm(p);fx1340Inject();fx1340Render();};
const fx1340OrigCollectReminders=collectReminders;
collectReminders=function(){
  const base=fx1340OrigCollectReminders(),extra=[];
  for(const p of db.pets){
    if(fxIsMemorial(p))continue;fxEnsure(p);
    for(const r of p.documents){
      if(!r.expiry_date)continue;
      const n=daysUntil(r.expiry_date),remind=Number(r.remind_days)||30;
      if(n!==null&&n<=remind)
        extra.push({pet:p,kind:"证件到期",tab:"cards",key:"documents",recId:r.id,
          name:`${r.name}${n<0?"已过期 "+(-n)+" 天":n===0?"今天到期":"还有 "+n+" 天到期"}，记得续办`,
          next_date:r.expiry_date});
    }
  }
  return base.concat(extra).sort((a,b)=>a.next_date.localeCompare(b.next_date));
};
const fx1340OrigCompleteReminder=completeReminder;
completeReminder=async function(r){
  if(r.key==="documents"){
    const p=r.pet;fxEnsure(p);
    const rec=p.documents.find(x=>x.id===r.recId);if(!rec)return;
    const v=await showModal({title:"续办了？",text:`${rec.name}原到期 ${fmtDate(rec.expiry_date)}。填续办后的新到期日。`,
      input:true,inputType:"date",label:"新到期日",okText:"保存"});
    if(v===null)return;
    if(!v||v<=todayStr()){toast("新到期日要晚于今天");return;}
    rec.expiry_date=v;p.updated_at=nowIso();saveDb();remindersCache=null;loadReminders();
    if(currentPet===p)fx1340Render();
    toast(`已更新，${rec.name}新到期日 ${fmtDate(v)}`);
    return;
  }
  return fx1340OrigCompleteReminder(r);
};
(function fx1340BindHome(){
  const open=async(title,tab,anchor)=>{
    const pet=await fxPickPet(title);if(!pet)return;
    openPet(pet.id,tab);
    setTimeout(()=>{fx1340Inject();fx1340Render();viewEl(anchor)?.scrollIntoView({block:"center"});},80);
  };
  viewEl("homeWalkBtn")?.addEventListener("click",()=>open("给哪只计时？","daily","fx1340Daily"));
  viewEl("homeExpenseBtn")?.addEventListener("click",()=>open("看哪只的花费？","cards","fx1340Cards"));
  viewEl("homeDocBtn")?.addEventListener("click",()=>open("记哪只的证件？","cards","fx1340Cards"));
})();
