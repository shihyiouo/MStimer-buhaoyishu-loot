'use strict';
const $=id=>document.getElementById(id),socket=io({reconnection:true,reconnectionDelay:800,reconnectionDelayMax:7000});
let bosses=[],boss=null,roomCode='',nickname='',captain=false,captainPin='',state={timers:{},standby:{},logs:[],ranges:{},users:[]},pip=null,backCh=1,backBoss='',backMode='death',joining=false,joined=false;
let soundOn=localStorage.getItem('mouse_sound')!=='off',volume=Number(localStorage.getItem('mouse_volume')??45),audioCtx=null,lastSoundId='',lastReadySoundId='',serverClockOffset=0;
const escapeHtml=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const k=(b,ch)=>b+':'+ch,fmt=t=>new Date(t).toLocaleTimeString('zh-TW',{hour:'2-digit',minute:'2-digit',hour12:false});
const syncedNow=()=>Date.now()+serverClockOffset;
function syncClock(serverNow){if(Number.isFinite(Number(serverNow)))serverClockOffset=Number(serverNow)-Date.now()}
const countdown=ms=>{let s=Math.max(0,Math.ceil(ms/1000));return [Math.floor(s/3600),Math.floor(s%3600/60),s%60].map(x=>String(x).padStart(2,'0')).join(':')};
const ranges=b=>state.ranges[b.id]||b;
function status(b,ch){const t=state.timers[k(b.id,ch)],wait=state.standby[k(b.id,ch)]||[];if(!t)return {kind:'neutral',label:'未記錄',wait};const r=ranges(b),start=t.at+r.min*60000,end=t.at+r.max*60000,now=syncedNow();const kind=now>=end?'overdue':now>=start?'ready':'running';const label=kind==='overdue'?'已超時':kind==='ready'?countdown(end-now):countdown(Math.min(r.min*60000,Math.max(0,start-now)));return {kind,label,wait,t,start,end}}
function toast(s){const el=$('toast');el.textContent=s;el.classList.add('show');clearTimeout(el._timer);el._timer=setTimeout(()=>el.classList.remove('show'),2800)}
function send(event,data,done){if(!joined||!socket.connected){toast('尚未連上房間，正在重新連線');return}socket.timeout(12000).emit(event,data,(err,res)=>{if(err)return toast('同步逾時，請先確認頻道狀態');if(!res?.ok)return toast(res?.error||'操作失敗');done?.(res)})}
// Audio assets are loaded once per page; server events trigger synchronized playback.
const soundAssets={kill:new Audio('/kill-soft.mp3'),ready:new Audio('/ready-soft.wav')};
Object.values(soundAssets).forEach(a=>{a.preload='auto';a.load()});
function playAsset(type){
 if(!soundOn)return;
 try{
  const a=soundAssets[type].cloneNode(true);
  a.volume=Math.max(0,Math.min(1,volume/100));
  a.play().catch(()=>{}); // Browsers require a prior user gesture to unlock audio.
 }catch(e){console.warn('音效播放失敗',e)}
}
function playSound(){playAsset('kill')}
function playReadySound(){playAsset('ready')}
function unlockSound(){
 if(!soundOn)return;
 // Silent first-gesture media unlock for browsers that allow subsequent event sounds.
 for(const a of Object.values(soundAssets)){
  if(a.dataset.unlocked)continue;
  a.muted=true;
  const p=a.play();
  if(p&&p.then)p.then(()=>{a.pause();a.currentTime=0;a.muted=false;a.dataset.unlocked='1'}).catch(()=>{a.muted=false});
 }
}
function setSoundUI(){$('soundBtn').textContent=soundOn?'🔊 音效開':'🔇 音效關';$('volume').value=volume}
function choose(id){closeChannelMenu(document);if(pip&&!pip.closed)closeChannelMenu(pip.document);const b=bosses.find(x=>x.id===id);if(!b)return;boss=b;renderAll()}
function bossButtons(compact=false){return bosses.map(b=>compact?`<button data-boss="${b.id}" class="${boss.id===b.id?'active':''}" title="${escapeHtml(b.name)}"><img src="${b.image}" alt="${escapeHtml(b.name)}"></button>`:`<button class="boss-btn ${boss.id===b.id?'active':''}" data-boss="${b.id}"><img src="${b.image}" alt=""><span><strong>${escapeHtml(b.name)}</strong><small>Lv.${b.level} · ${b.min===b.max?b.min:b.min+'～'+b.max} 分</small></span></button>`).join('')}
function channels(compact=false){
 let html='';
 for(let ch=1;ch<=60;ch++){
  const s=status(boss,ch);
  const killer=s.t?.by ? escapeHtml(s.t.by) : '';
  const killerLabel=killer?`<small class="channel-killer" title="擊殺者：${killer}">⚔ ${killer}</small>`:'';
  html+=compact
   ? `<button class="${s.kind}" data-ch="${ch}" title="CH ${ch}：${escapeHtml(s.label)}"><span>${ch}</span></button>`
   : `<button class="channel ${s.kind} ${s.wait.length?'waiting':''}" data-ch="${ch}" title="左鍵選擇擊殺或待命／右鍵補登${killer?'｜擊殺者：'+killer:''}"><span class="ch">CH ${String(ch).padStart(2,'0')}</span><span class="count">${escapeHtml(s.label)}</span>${killerLabel}${s.wait.length?`<small class="standby-names" title="${escapeHtml(s.wait.join('、'))}">👥 待命：${escapeHtml(s.wait.join('、'))}</small>`:''}</button>`;
 }
 return html;
}
function rows(){const active=[],ready=[];for(let ch=1;ch<=60;ch++){const s=status(boss,ch);if(s.kind==='neutral'&&!s.wait.length)continue;(s.kind==='ready'||s.kind==='overdue'?ready:active).push({ch,s})}active.sort((a,b)=>(a.s.start||Infinity)-(b.s.start||Infinity));ready.sort((a,b)=>(a.s.start||Infinity)-(b.s.start||Infinity));return {active,ready}}
function rowHtml(ch,s,showKill=false){return `<div data-track-ch="${ch}" class="track-row"><img src="${boss.image}" alt=""><div class="track-meta"><strong>CH ${String(ch).padStart(2,'0')}</strong> <small><span class="track-killer">${escapeHtml(s.t?.by||'待命中')}</span> · ${s.t?fmt(s.t.at):'未記錄'} ${s.wait.length?' · 👥 待命：'+escapeHtml(s.wait.join('、')):''}</small></div><span class="track-time">${escapeHtml(s.label)}${s.t?`<small class="track-window">${fmt(s.start)}～${fmt(s.end)}</small>`:''}</span>${showKill?`<button class="kill" data-act="kill" data-ch="${ch}">擊殺</button>`:''}<button class="wait" data-act="standby" data-ch="${ch}">待命</button></div>`}
function pipRowHtml(ch,s,showKill=false){
 const killer=escapeHtml(s.t?.by||'待命中');
 const respawn=s.t?`${fmt(s.start)}～${fmt(s.end)}`:'';
 // Only PiP countdown-list rows warn during the final five minutes before the minimum respawn time.
 const untilReady=s.t&&Number.isFinite(s.start)?s.start-syncedNow():Infinity;
 const soon=s.kind==='running'&&untilReady>0&&untilReady<=5*60*1000;
 return `<div data-track-ch="${ch}" class="track-row pip-compact-row ${s.kind}${soon?' pip-soon':''}"><img src="${boss.image}" alt=""><div class="pip-compact-meta"><div class="pip-compact-head"><strong>CH ${String(ch).padStart(2,'0')}</strong><span class="pip-compact-killer">${killer}</span>${soon?'<span class="pip-soon-label">⚠ 即將出現</span>':''}<span class="pip-compact-window">${respawn}</span></div><small>${s.t?fmt(s.t.at):'未記錄'}${s.wait.length?' · <span class="pip-standby-id">👥 待命：'+escapeHtml(s.wait.join('、'))+'</span>':''}</small></div><span class="pip-compact-count">${escapeHtml(s.label)}</span>${showKill?`<button class="kill" data-act="kill" data-ch="${ch}">擊殺</button>`:''}<button class="wait" data-act="standby" data-ch="${ch}">待命</button></div>`;
}
function pipTrackingHtml(){const {active,ready}=rows();return `<div class="track-group"><h4>⏳ 倒數中 (${active.length})</h4>${active.map(({ch,s})=>pipRowHtml(ch,s,false)).join('')||'<div class="empty">目前沒有倒數</div>'}</div><div class="track-group"><h4 class="loot-heading"><span>✨ 出現中 (${ready.length})</span>${lootButtonHtml()}</h4>${ready.map(({ch,s})=>pipRowHtml(ch,s,true)).join('')||'<div class="empty">目前沒有已出現的頻道</div>'}</div>`}
function trackingHtml(){const {active,ready}=rows();return `<div class="track-group"><h4>⏳ 倒數中 (${active.length})</h4>${active.map(({ch,s})=>rowHtml(ch,s,false)).join('')||'<div class="empty">目前沒有倒數</div>'}</div><div class="track-group"><h4 class="loot-heading"><span>✨ 出現中 (${ready.length})</span>${lootButtonHtml()}</h4>${ready.map(({ch,s})=>rowHtml(ch,s,true)).join('')||'<div class="empty">目前沒有已出現的頻道</div>'}</div>`}
let statsSelectedBoss='all';
let statsPeriod='round';
function renderStats(){
 const target=$('statsContent');if(!target)return;
 const raw=state.killStats||{total:0,byBoss:{},byPlayer:{},byBossPlayer:{}};
 const st=statsPeriod==='history'?(raw.history||raw):raw;
 const selected=bosses.find(b=>b.id===statsSelectedBoss)||null;
 const options='<option value="all">全部野王（公會總排行）</option>'+bosses.map(b=>`<option value="${escapeHtml(b.id)}" ${selected?.id===b.id?'selected':''}>${escapeHtml(b.name)}</option>`).join('');
 const count=selected?(st.byBoss?.[selected.id]||0):(st.total||0);
 const ranking=selected?(st.byBossPlayer?.[selected.id]||{}):(st.byPlayer||{});
 const players=Object.entries(ranking).filter(([,n])=>n>0).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],'zh-Hant'));
 const last=raw.lastKillAt?new Date(raw.lastKillAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'尚無本輪擊殺';
 const next=raw.resetAt?new Date(raw.resetAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'等待下一次擊殺';
 const rankingTitle=selected?`${escapeHtml(selected.name)}｜玩家擊殺排行榜`:'全部野王｜玩家擊殺排行榜';
 const playerRows=players.length?players.map(([name,n],i)=>`<div class="stats-entry stats-player-row"><span><span class="stats-rank">${i<3?['🥇','🥈','🥉'][i]:`${i+1}.`}</span> ${escapeHtml(name)}</span><b>${Number(n).toLocaleString()} 隻</b></div>`).join(''):'<div class="empty">目前尚無擊殺紀錄</div>';
 target.innerHTML=`<div class="stats-filter"><label for="statsPeriodSelect">統計期間</label><select id="statsPeriodSelect"><option value="round" ${statsPeriod==='round'?'selected':''}>本輪戰績（12 小時無擊殺重置）</option><option value="history" ${statsPeriod==='history'?'selected':''}>歷史總戰績（持續累計）</option></select><label for="statsBossSelect">選擇野王</label><select id="statsBossSelect">${options}</select></div><div class="stats-summary-grid"><div class="stats-total"><span>${selected?'目前野王擊殺':'全部野王擊殺'}</span><div><strong>${Number(count).toLocaleString()}</strong><small>隻</small></div></div><div class="stats-total"><span>全部野王總擊殺</span><div><strong>${Number(st.total||0).toLocaleString()}</strong><small>隻</small></div></div></div><section class="stats-ranking"><h4>👑 ${rankingTitle}</h4>${playerRows}</section><p class="stats-subtitle stats-reset-note">本輪最後擊殺：${escapeHtml(last)}｜預計重置：${escapeHtml(next)}（台灣時間）</p>`;
 target.querySelector('#statsBossSelect').addEventListener('change',e=>{statsSelectedBoss=e.target.value;renderStats()});
 target.querySelector('#statsPeriodSelect').addEventListener('change',e=>{statsPeriod=e.target.value;renderStats()});
}
function renderAll(){if(!boss)return;renderStats();$('bossList').innerHTML=bossButtons();$('bossImage').src=boss.image;$('bossName').textContent=boss.name;$('bossMeta').textContent=`Lv.${boss.level} · HP ${boss.hp.toLocaleString()} · 經驗 ${boss.xp.toLocaleString()}`;const r=ranges(boss);$('minRange').value=r.min;$('maxRange').value=r.max;renderLive();$('onlineCount').textContent=state.users.length+' 人';$('onlineUsers').innerHTML=(state.members||state.users.map(n=>({name:n,id:''}))).map(m=>`<div class="user member-row"><span>🟢 ${escapeHtml(m.name)}</span>${captain&&m.id&&m.id!==socket.id?`<button type="button" class="member-kick" data-kick-id="${escapeHtml(m.id)}" data-kick-name="${escapeHtml(m.name)}">踢除</button>`:''}</div>`).join('')||'<div class="empty">尚無在線成員</div>';$('logs').innerHTML=state.logs.slice(0,65).map(x=>`<div class="log"><small>${fmt(x.at)}</small><b>${escapeHtml(x.name)}</b>｜${escapeHtml(x.action)} ${escapeHtml(bosses.find(b=>b.id===x.boss)?.name||'')}${x.ch>0?' CH '+String(x.ch).padStart(2,'0'):''}</div>`).join('')||'<div class="empty">暫無紀錄</div>'}
function renderLive(){if(!boss)return;$('channelGrid').innerHTML=channels();const mainTracking=$('mainTracking');if(mainTracking)renderMainTracking(mainTracking);const {active,ready}=rows();$('running').textContent=active.filter(x=>x.s.t).length;$('ready').textContent=ready.length;$('waiting').textContent=Array.from({length:60},(_,i)=>status(boss,i+1)).filter(x=>x.wait.length).length;renderPip();refreshLootPanels()}
function kill(ch,bid=boss.id){send('action',{type:'kill',boss:bid,ch},()=>toast('CH '+ch+' 已重新開始倒數'))}
// 頻道左鍵選單：只更動操作方式，不修改原本頁面排版。
function closeChannelMenu(doc=document){doc.getElementById('mouseChannelMenu')?.remove()}
function channelMenu(e,ch,doc=document){
  closeChannelMenu(doc);
  const menu=doc.createElement('div');
  menu.id='mouseChannelMenu';menu.className='mouse-channel-menu';
  menu.innerHTML=`<div class="mouse-channel-menu-title">CH ${String(ch).padStart(2,'0')}｜選擇操作</div><button type="button" data-mouse-action="kill">⚔️ 擊殺／取消擊殺</button><button type="button" data-mouse-action="standby">👥 待命／取消待命</button><button type="button" data-mouse-action="cancel">取消</button>`;
  doc.body.appendChild(menu);
  const win=doc.defaultView,rect=menu.getBoundingClientRect();
  menu.style.left=Math.max(8,Math.min(e.clientX,win.innerWidth-rect.width-8))+'px';
  menu.style.top=Math.max(8,Math.min(e.clientY+6,win.innerHeight-rect.height-8))+'px';
  menu.addEventListener('click',ev=>{
    const btn=ev.target.closest('[data-mouse-action]');if(!btn)return;
    const act=btn.dataset.mouseAction;closeChannelMenu(doc);
    if(act==='kill')toggleKill(ch);else if(act==='standby')standby(ch);
  });
}
function bindChannelMenuDismiss(doc){
  doc.addEventListener('pointerdown',e=>{const m=doc.getElementById('mouseChannelMenu');if(m&&!m.contains(e.target)&&!e.target.closest('[data-ch]'))closeChannelMenu(doc)});
  doc.addEventListener('keydown',e=>{if(e.key==='Escape')closeChannelMenu(doc)});
}
function toggleKill(ch,bid=boss.id){send('action',{type:'toggle',boss:bid,ch},()=>toast('CH '+ch+' 已切換擊殺／取消狀態'))}
function standby(ch,bid=boss.id){send('standby',{boss:bid,ch},()=>toast('CH '+ch+' 待命狀態已更新'))}
function actionClick(e){if(e.target.closest('[data-loot-launch]')){openLoot(document);return}const a=e.target.closest('[data-act]');if(!a)return;const ch=Number(a.dataset.ch);if(a.dataset.act==='kill')kill(ch);if(a.dataset.act==='standby')standby(ch)}
function openBackfill(ch,bid=boss.id){closeChannelMenu(document);if(pip&&!pip.closed)closeChannelMenu(pip.document);backCh=ch;backBoss=bid;backMode='death';$('modeRespawn').textContent='改輸入重生時間';$('backfillTitle').textContent=`🕘 回報 CH ${ch} 死亡時間`;const n=new Date();$('backHour').value=n.getHours();$('backMinute').value=n.getMinutes();$('backfillError').textContent='';$('backfillDialog').showModal()}
function backfillTime(){const h=Number($('backHour').value),m=Number($('backMinute').value);if(!Number.isInteger(h)||!Number.isInteger(m)||h<0||h>23||m<0||m>59)return null;const now=new Date(),d=new Date(now);d.setHours(h,m,0,0);if(d.getTime()>now.getTime()+60000)d.setDate(d.getDate()-1);return d.getTime()}
function saveBackfill(e){e.preventDefault();const at=backfillTime();if(at===null){$('backfillError').textContent='請輸入正確的 00～23 時與 00～59 分';return}send('action',{type:backMode==='death'?'backfill':'respawn',boss:backBoss,ch:backCh,at},()=>{$('backfillDialog').close();toast('補登成功')})}
function switchRoom(){const d=$('roomDialog');if(!d.open)d.showModal()}
function join(name,code,{automatic=false}={}){name=String(name).trim();code=String(code).trim();if(!name||!/^[0-9]{6}$/.test(code)){if(!automatic)$('roomError').textContent='請填寫暱稱與 6 位數房間通行碼';return}nickname=name;roomCode=code;joined=false;captain=false;refreshLootPanels();setCaptainUI();if(!socket.connected){$('connection').textContent='● 等待伺服器連線';return}if(joining)return;joining=true;$('connection').textContent='● 正在恢復房間';socket.timeout(12000).emit('join',{name,code},(err,res)=>{joining=false;if(err){$('connection').textContent='● 正在重試連線';return}if(!res?.ok){$('connection').textContent='● 房間驗證失敗';if(automatic){toast('無法自動進房：'+res.error);if(!$('roomDialog').open)$('roomDialog').showModal()}else $('roomError').textContent=res?.error||'加入失敗';return}joined=true;if(res.state&&res.state.code===code){state=res.state;syncClock(res.state.serverNow);renderAll()}localStorage.setItem('mouse_name',name);localStorage.setItem('mouse_code',code);$('connection').textContent='● 已連線';$('connection').classList.add('ok');$('roomLabel').textContent='🏠 '+code;if($('roomDialog').open)$('roomDialog').close();$('roomError').textContent='';if(captainPin)authenticateCaptain(captainPin,true);if(!automatic)toast(res.created?'已建立房間 '+code:'已加入房間 '+code)})}
// Keep the PiP DOM alive between one-second ticks. This prevents image reloads and scroll jumps.
function patchPipNode(oldNode,newNode){
 if(oldNode.nodeType!==newNode.nodeType||oldNode.nodeName!==newNode.nodeName){oldNode.replaceWith(newNode.cloneNode(true));return}
 if(oldNode.nodeType===3){if(oldNode.nodeValue!==newNode.nodeValue)oldNode.nodeValue=newNode.nodeValue;return}
 if(oldNode.nodeType!==1)return;
 for(const attr of [...oldNode.attributes])if(!newNode.hasAttribute(attr.name))oldNode.removeAttribute(attr.name);
 for(const attr of [...newNode.attributes])if(oldNode.getAttribute(attr.name)!==attr.value)oldNode.setAttribute(attr.name,attr.value);
 // Do not replace an image element while its URL stays the same.
 const oldChildren=[...oldNode.childNodes],newChildren=[...newNode.childNodes];
 for(let i=0;i<newChildren.length;i++){
  if(!oldChildren[i])oldNode.appendChild(newChildren[i].cloneNode(true));
  else patchPipNode(oldChildren[i],newChildren[i]);
 }
 for(let i=newChildren.length;i<oldChildren.length;i++)oldChildren[i].remove();
}
function reconcilePipRows(container,html){
 const template=container.ownerDocument.createElement('template');template.innerHTML=html;
 const desired=[...template.content.children];
 const existing=new Map([...container.querySelectorAll(':scope > [data-track-ch]')].map(el=>[el.dataset.trackCh,el]));
 desired.forEach((fresh,index)=>{
  const key=fresh.dataset.trackCh;let el=key?existing.get(key):null;
  if(el){patchPipNode(el,fresh);existing.delete(key)}else el=fresh;
  const current=container.children[index];if(current!==el)container.insertBefore(el,current||null);
 });
 for(const el of existing.values())el.remove();
 while(container.children.length>desired.length)container.lastElementChild.remove();
}
// 戰利品：獨立清單，與主畫面和子母畫面的同房間資料即時同步。
let lootCatalog={};
const LOOT_DIALOG_ID='mouseLootDialog';
const lootAvailable=id=>Array.isArray(lootCatalog[id]);
const lootCount=(bid,id)=>Math.max(0,Number(state.loot?.[bid]?.[id])||0);
const lootTotal=bid=>(lootCatalog[bid]||[]).reduce((sum,item)=>sum+lootCount(bid,item.id),0);
const lootConnected=()=>joined&&socket.connected&&state.code===roomCode;
function lootButtonHtml(){
 if(!boss||!lootAvailable(boss.id))return '';
 return `<button type="button" class="loot-launch" data-loot-launch ${lootConnected()?'':'disabled'} title="登記目前野王戰利品">📦 戰利品 <span>${lootTotal(boss.id)}</span></button>`;
}
function syncLootButton(header){
 if(!header)return;
 const existing=header.querySelector('[data-loot-launch]');
 if(!boss||!lootAvailable(boss.id)){existing?.remove();return}
 if(!existing){header.insertAdjacentHTML('beforeend',lootButtonHtml());return}
 existing.disabled=!lootConnected();
 const value=String(lootTotal(boss.id));
 if(existing.querySelector('span').textContent!==value)existing.querySelector('span').textContent=value;
}
function openLoot(doc=document){
 if(!boss||!lootAvailable(boss.id))return;
 if(!lootConnected()){toast('請先加入房間');return}
 closeChannelMenu(doc);
 doc.getElementById(LOOT_DIALOG_ID)?.remove();
 const d=doc.createElement('dialog');
 d.id=LOOT_DIALOG_ID;d.className='loot-dialog';d.dataset.lootBoss=boss.id;d.dataset.lootRoom=roomCode;
 const bid=boss.id;
 d.setAttribute('aria-labelledby','mouseLootTitle');
 d.innerHTML=`<section class="loot-sheet">
  <header class="loot-title"><img src="${escapeHtml(boss.image)}" alt=""><div><h3 id="mouseLootTitle">戰利品 · ${escapeHtml(boss.name)}</h3><small>房間 ${escapeHtml(roomCode)} · 即時同步</small></div><button type="button" class="loot-close" data-loot-close aria-label="關閉戰利品">✕</button></header>
  <div class="loot-summary"><span>本房間已登記 <strong data-loot-total>0</strong> 件</span><button type="button" class="loot-filter" data-loot-filter aria-pressed="false">只看已登記</button></div>
  <input class="loot-search" type="search" placeholder="搜尋道具名稱…" aria-label="搜尋道具名稱" autocomplete="off">
  <div class="loot-list" aria-label="戰利品道具清單"></div>
  <p class="loot-message" role="status" aria-live="polite">點＋登記，點−修正數量。</p>
 </section>`;
 const list=d.querySelector('.loot-list');
 let category='';
 for(const item of lootCatalog[bid]){
  if(item.category!==category){
   category=item.category;
   const section=doc.createElement('div');section.className='loot-category';section.dataset.category=category;section.textContent=category;list.append(section);
  }
  const row=doc.createElement('div');row.className='loot-row';row.dataset.lootItem=item.id;row.dataset.category=item.category;
  row.innerHTML=`<span class="loot-icon"><img src="${escapeHtml(item.image)}" alt=""></span><span class="loot-name">${escapeHtml(item.name)}</span><div class="loot-quantity"><button type="button" data-loot-delta="-1" aria-label="${escapeHtml(item.name)} 減少一件">−</button><output>0</output><button type="button" data-loot-delta="1" aria-label="${escapeHtml(item.name)} 增加一件">＋</button></div>`;
  list.append(row);
 }
 const empty=doc.createElement('div');empty.className='loot-empty';empty.hidden=true;empty.textContent='找不到符合的道具';list.append(empty);
 d.addEventListener('input',e=>{if(e.target.matches('.loot-search'))refreshLootDialog(d)});
 d.addEventListener('click',e=>{
  if(e.target.closest('[data-loot-close]')){d.close();return}
  const f=e.target.closest('[data-loot-filter]');
  if(f){f.setAttribute('aria-pressed',String(f.getAttribute('aria-pressed')!=='true'));refreshLootDialog(d);return}
  const b=e.target.closest('[data-loot-delta]');if(!b||b.disabled)return;
  if(!lootConnected()||d.dataset.lootRoom!==roomCode){d.querySelector('.loot-message').textContent='尚未連上房間';return}
  const id=b.closest('[data-loot-item]').dataset.lootItem,delta=Number(b.dataset.lootDelta),code=roomCode;
  socket.timeout(12000).emit('loot-adjust',{boss:bid,item:id,delta},(err,res)=>{
   if(!d.isConnected||!d.open||code!==roomCode)return;
   d.querySelector('.loot-message').textContent=err?'同步逾時，請先確認數量再操作':!res?.ok?(res?.error||'登記失敗'):'已同步至房間';
  });
 });
 d.addEventListener('close',()=>d.remove());
 doc.body.append(d);d.showModal();refreshLootDialog(d);
 // Avoid triggering the phone keyboard/opening a search field automatically.
 d.querySelector('[data-loot-close]').focus({preventScroll:true});
}
function refreshLootDialog(d){
 if(!d?.open)return;
 if(d.dataset.lootRoom!==roomCode||d.dataset.lootBoss!==boss?.id){d.close();return}
 const bid=d.dataset.lootBoss,term=d.querySelector('.loot-search').value.trim().toLowerCase(),registered=d.querySelector('[data-loot-filter]').getAttribute('aria-pressed')==='true',connected=lootConnected();
 let visible=0;const groups=new Set();
 for(const row of d.querySelectorAll('[data-loot-item]')){
  const count=lootCount(bid,row.dataset.lootItem),out=row.querySelector('output');
  const value=String(count);if(out.textContent!==value)out.textContent=value;
  row.querySelector('[data-loot-delta="-1"]').disabled=!connected||count<=0;
  row.querySelector('[data-loot-delta="1"]').disabled=!connected||count>=999999;
  row.classList.toggle('has-loot',count>0);
  const show=row.querySelector('.loot-name').textContent.toLowerCase().includes(term)&&(!registered||count>0);
  row.hidden=!show;if(show){visible++;groups.add(row.dataset.category)}
 }
 for(const h of d.querySelectorAll('.loot-category'))h.hidden=!groups.has(h.dataset.category);
 const total=d.querySelector('[data-loot-total]'),value=String(lootTotal(bid));if(total.textContent!==value)total.textContent=value;
 const empty=d.querySelector('.loot-empty');empty.hidden=visible>0;empty.textContent=registered&&!term?'目前尚無登記的戰利品':'找不到符合的道具';
}
function refreshLootPanels(){
 refreshLootDialog(document.getElementById(LOOT_DIALOG_ID));
 if(pip&&!pip.closed)refreshLootDialog(pip.document.getElementById(LOOT_DIALOG_ID));
}

// 主畫面同樣保留清單節點，不讓每秒倒數重建戰利品按鈕。
function renderMainTracking(root){
 if(!root.querySelector('.main-active')){
  root.innerHTML='<div class="track-group main-active"><h4></h4><div class="main-row-list"></div></div><div class="track-group main-ready"><h4 class="loot-heading"><span class="loot-heading-label"></span></h4><div class="main-row-list"></div></div>';
 }
 const {active,ready}=rows(),scrollTop=root.scrollTop;
 for(const [selector,items,showKill,label,empty] of [
  ['.main-active',active,false,'⏳ 倒數中','目前沒有倒數'],
  ['.main-ready',ready,true,'✨ 出現中','目前沒有已出現的頻道']]){
  const group=root.querySelector(selector),heading=group.querySelector('h4');
  if(showKill){heading.querySelector('.loot-heading-label').textContent=`${label} (${items.length})`;syncLootButton(heading)}
  else heading.textContent=`${label} (${items.length})`;
  reconcilePipRows(group.querySelector('.main-row-list'),items.length?items.map(({ch,s})=>rowHtml(ch,s,showKill)).join(''):`<div class="empty">${empty}</div>`);
 }
 if(root.scrollTop!==scrollTop)root.scrollTop=scrollTop;
}
function renderPip(){
 if(!pip||pip.closed||!boss)return;
 const doc=pip.document,root=doc.getElementById('pipRoot');if(!root)return;
 if(!root.querySelector('.pip-bosses')){
  root.innerHTML=`<div class="pip-header"><span>🐭 不好意鼠野王計時器</span><small></small></div><div class="pip-bosses"></div><div class="pip-grid"></div><p class="pip-note">左鍵選擇擊殺或待命 · 右鍵補登 · 與主網頁即時同步</p><h4>📋 進行中頻道</h4><div class="pip-tracking"><div class="track-group pip-active"><h4></h4><div class="pip-row-list"></div></div><div class="track-group pip-ready"><h4></h4><div class="pip-row-list"></div></div></div>`;
 }
 root.querySelector('.pip-header small').textContent=roomCode;
 const bossArea=root.querySelector('.pip-bosses');
 if(bossArea.dataset.ids!==bosses.map(b=>b.id).join('|')){
  bossArea.innerHTML=bossButtons(true);bossArea.dataset.ids=bosses.map(b=>b.id).join('|');
 }
 for(const button of bossArea.querySelectorAll('[data-boss]'))button.classList.toggle('active',button.dataset.boss===boss.id);
 const grid=root.querySelector('.pip-grid');
 if(grid.children.length!==60)grid.innerHTML=channels(true);
 else for(let ch=1;ch<=60;ch++){
  const button=grid.children[ch-1],st=status(boss,ch);
  if(button.className!==st.kind)button.className=st.kind;
  const title=`CH ${ch}：${st.label}`;if(button.title!==title)button.title=title;
 }
 const {active,ready}=rows();
 for(const [selector,items,showKill,label,empty] of [
  ['.pip-active',active,false,'⏳ 倒數中','目前沒有倒數'],
  ['.pip-ready',ready,true,'✨ 出現中','目前沒有已出現的頻道']]){
  const group=root.querySelector(selector),heading=group.querySelector('h4');
  if(showKill){
   if(!heading.querySelector('.loot-heading-label')){heading.classList.add('loot-heading');heading.innerHTML='<span class="loot-heading-label"></span>'}
   heading.querySelector('.loot-heading-label').textContent=`${label} (${items.length})`;syncLootButton(heading);
  }else heading.textContent=`${label} (${items.length})`;
  const list=group.querySelector('.pip-row-list');
  const scrollTop=group.scrollTop;
  reconcilePipRows(list,items.length?items.map(({ch,s})=>pipRowHtml(ch,s,showKill)).join(''):`<div class="empty">${empty}</div>`);
  if(group.scrollTop!==scrollTop)group.scrollTop=scrollTop;
 }
}
async function openPip(){if(!('documentPictureInPicture' in window))return toast('此瀏覽器不支援文件子母畫面，請使用新版 Chrome 或 Edge');if(pip&&!pip.closed){pip.focus();return}try{const w=await documentPictureInPicture.requestWindow({width:610,height:660});pip=w;w.document.title='不好意鼠野王計時器';const css=w.document.createElement('link');css.rel='stylesheet';css.href=new URL('/style.css?v=20261218-loot',location.href).href;w.document.head.appendChild(css);w.document.body.className='pip-body';w.document.body.innerHTML='<div class="pip-root" id="pipRoot"></div>';w.document.addEventListener('click',e=>{if(e.target.closest('[data-loot-launch]')){openLoot(w.document);return}const b=e.target.closest('[data-boss]');if(b){choose(b.dataset.boss);return}const a=e.target.closest('[data-act]');if(a){if(a.dataset.act==='kill')kill(Number(a.dataset.ch));else standby(Number(a.dataset.ch));return}const c=e.target.closest('[data-ch]');if(c)channelMenu(e,Number(c.dataset.ch),w.document)});w.document.addEventListener('contextmenu',e=>{const c=e.target.closest('[data-ch]');if(c){e.preventDefault();openBackfill(Number(c.dataset.ch))}});bindChannelMenuDismiss(w.document);w.addEventListener('pagehide',()=>{pip=null});renderPip()}catch(e){toast('子母畫面無法開啟：'+e.message)}}
// Add the button next to the existing respawn-range Save button; no HTML file change needed.
function installClearBossButton(){
 if($('clearBoss'))return;
 const saveButton=$('saveRange');
 if(!saveButton)return;
 const button=document.createElement('button');
 button.type='button';button.id='clearBoss';button.textContent='🗑 一鍵清除本王';
 button.title='清除目前選擇野王的全部 60 個頻道（房間成員皆可操作）';
 button.style.cssText='margin-left:8px;background:#a52d39;color:#fff;border:1px solid #e36b77;border-radius:7px;padding:9px 12px;cursor:pointer;font-weight:700;white-space:nowrap';
 saveButton.insertAdjacentElement('afterend',button);
 button.addEventListener('click',()=>{
  if(!joined)return toast('請先加入房間');
  if(!boss)return;
  const targetBoss=boss;
  if(!confirm(`確定清除「${targetBoss.name}」全部 60 個頻道的擊殺、倒數、出現中、已超時及待命紀錄嗎？\n其他野王不受影響。此操作無法復原。`))return;
  button.disabled=true;
  send('clear-boss',{boss:targetBoss.id},res=>toast(`已清除 ${targetBoss.name} 的 ${res.cleared} 個頻道紀錄`));
  // Re-enable after the request completes or times out.
  setTimeout(()=>{button.disabled=false},13000);
 });
}
function setCaptainUI(){$('captainBtn').textContent=captain?'👑 隊長已驗證':'👑 隊長登入';$('saveRange').disabled=!captain;$('minRange').disabled=!captain;$('maxRange').disabled=!captain;if($('clearBoss'))$('clearBoss').disabled=false}
function authenticateCaptain(pin,silent){if(!joined)return;socket.timeout(12000).emit('captain-login',{pin},(err,res)=>{if(err||!res?.ok){if(!silent)$('captainError').textContent=res?.error||'驗證逾時';return}captain=true;captainPin=pin;setCaptainUI();renderAll();if($('captainDialog').open)$('captainDialog').close();if(!silent)toast('👑 頑皮麻糬隊長權限已啟用')})}
function kickMember(id,name){
 if(!captain||!joined)return toast('只有隊長能踢除玩家');
 if(!id||!confirm(`確定要將「${name}」踢出房間嗎？\n對方之後仍可重新加入。`))return;
 send('captain-kick',{id},()=>toast('已踢除 '+name));
}
function initEvents(){$('statsBtn').addEventListener('click',()=>{renderStats();$('statsDialog').showModal()});$('closeStats').addEventListener('click',()=>$('statsDialog').close());installClearBossButton();bindChannelMenuDismiss(document);$('onlineUsers').addEventListener('click',e=>{const b=e.target.closest('[data-kick-id]');if(b)kickMember(b.dataset.kickId,b.dataset.kickName)});document.addEventListener('pointerdown',unlockSound,{once:true});$('soundBtn').addEventListener('click',()=>{soundOn=!soundOn;localStorage.setItem('mouse_sound',soundOn?'on':'off');setSoundUI();if(soundOn){unlockSound()}});$('volume').addEventListener('input',e=>{volume=Number(e.target.value);localStorage.setItem('mouse_volume',volume)});$('switchRoom').addEventListener('click',switchRoom);$('cancelRoom').addEventListener('click',()=>{if(joined)$('roomDialog').close();else toast('請先加入房間')});$('roomForm').addEventListener('submit',e=>{e.preventDefault();join($('nickname').value,$('roomCode').value)});$('captainBtn').addEventListener('click',()=>{if(!joined)return toast('請先加入房間');$('captainError').textContent='';$('captainDialog').showModal()});$('captainForm').addEventListener('submit',e=>{e.preventDefault();authenticateCaptain($('captainPin').value,false)});document.querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',()=>$(b.dataset.close).close()));$('bossList').addEventListener('click',e=>{const b=e.target.closest('[data-boss]');if(b)choose(b.dataset.boss)});$('mainTracking').addEventListener('click',actionClick);$('channelGrid').addEventListener('click',e=>{const b=e.target.closest('[data-ch]');if(b)channelMenu(e,Number(b.dataset.ch))});$('channelGrid').addEventListener('contextmenu',e=>{const b=e.target.closest('[data-ch]');if(b){e.preventDefault();openBackfill(Number(b.dataset.ch))}});$('saveRange').addEventListener('click',()=>send('range',{boss:boss.id,min:Number($('minRange').value),max:Number($('maxRange').value)},()=>toast('已更新重生時間')));$('backfillForm').addEventListener('submit',saveBackfill);$('modeRespawn').addEventListener('click',()=>{backMode=backMode==='death'?'respawn':'death';$('backfillTitle').textContent=`🕘 回報 CH ${backCh} ${backMode==='death'?'死亡':'重生'}時間`;$('modeRespawn').textContent=backMode==='death'?'改輸入重生時間':'改輸入死亡時間'});$('clearChannel').addEventListener('click',()=>{if(!captain)return toast('只有隊長可以清除紀錄');if(!confirm(`確定將 CH ${backCh} 恢復待機？`))return;send('action',{type:'clear',boss:backBoss,ch:backCh},()=>{$('backfillDialog').close();toast('已恢復待機')})});$('pipBtn').addEventListener('click',openPip)}
socket.on('room-kicked',d=>{joined=false;captain=false;captainPin='';roomCode='';refreshLootPanels();localStorage.removeItem('mouse_code');setCaptainUI();$('connection').textContent='● 已被移出房間';$('connection').classList.remove('ok');$('roomLabel').textContent='';$('roomCode').value='';toast(d?.message||'你已被隊長移出房間');if(!$('roomDialog').open)$('roomDialog').showModal()});
socket.on('state',s=>{if(s.code!==roomCode)return;state=s;syncClock(s.serverNow);renderAll()});socket.on('kill-sound',d=>{if(d.id===lastSoundId)return;lastSoundId=d.id;playSound()});socket.on('ready-sound',d=>{if(d.id===lastReadySoundId)return;lastReadySoundId=d.id;playReadySound();toast('✨ '+(bosses.find(b=>b.id===d.boss)?.name||'野王')+' CH '+d.ch+' 可能重生！')});socket.on('connect',()=>{joining=false;$('connection').classList.remove('ok');if(nickname&&roomCode)join(nickname,roomCode,{automatic:true});else{$('connection').textContent='● 已連線，等待加入房間';if(!$('roomDialog').open)$('roomDialog').showModal()}});socket.on('disconnect',()=>{joined=false;joining=false;captain=false;refreshLootPanels();setCaptainUI();$('connection').textContent='● 斷線，正在自動重連';$('connection').classList.remove('ok')});socket.on('connect_error',()=>{$('connection').textContent='● 伺服器暫時無法連線'});socket.on('captain-status',d=>{captain=!!d.captain;setCaptainUI();renderAll()});

// 練功模式個人祈禱倒數：不修改野王、房間或擊殺統計資料。
const HOLY_DURATION=118000;
let holyStart=Number(localStorage.getItem('mouse_holy_start')||0);
let holyMuted=localStorage.getItem('mouse_holy_muted')==='yes';
let holyVolume=Math.max(0,Math.min(100,Number(localStorage.getItem('mouse_holy_volume')??15)));
let holyPrevSecond=null,holyPrevCycle=null;
const holyBell=new Audio('/holy-prayer-bell.wav');holyBell.preload='auto';
function holyChime(){
 if(holyMuted||holyVolume===0)return;
 try{const a=holyBell.cloneNode(true);a.volume=holyVolume/100;a.play().catch(()=>{});}catch(e){console.warn('祈禱音效無法播放',e)}
}
function holyTick(){
 const active=holyStart>0;
 const elapsed=active?Math.max(0,Date.now()-holyStart):0;
 const cycle=Math.floor(elapsed/HOLY_DURATION);
 const remain=active?HOLY_DURATION-(elapsed%HOLY_DURATION):HOLY_DURATION;
 const sec=Math.ceil(remain/1000);
 if(active&&holyPrevSecond!==null&&holyPrevCycle===cycle&&sec<holyPrevSecond){
  if([15,10,5].some(t=>holyPrevSecond>t&&sec<=t))holyChime();
 }
 holyPrevSecond=sec;holyPrevCycle=cycle;
 $('prayerTime').textContent=Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0');
 $('prayerProgress').style.width=(active?100*(1-remain/HOLY_DURATION):0)+'%';
 $('trainingMode').classList.toggle('training-warning',active&&sec<=15);
 $('prayerStart').textContent=active?'■ 停止':'▶ 開始';
 $('prayerMute').textContent=holyMuted?'🔕 提醒關':'🔔 提醒開';
 $('prayerMute').setAttribute('aria-pressed',String(!holyMuted));
 $('prayerStatus').textContent=!active?'點一下開始':sec<=15?'✨ 即將可以領祈禱！':'循環倒數中';
 $('prayerUser').textContent=nickname?'👤 '+nickname:'';
}
function setTimerMode(mode){
 const training=mode==='train';
 document.body.classList.toggle('is-training',training);
 $('trainingMode').hidden=!training;
 $('bossModeLayout').hidden=training;
 $('bossModeBtn').classList.toggle('mode-active',!training);
 $('trainModeBtn').classList.toggle('mode-active',training);
 $('bossModeBtn').setAttribute('aria-pressed',String(!training));
 $('trainModeBtn').setAttribute('aria-pressed',String(training));
 localStorage.setItem('mouse_timer_mode',training?'train':'boss');
 holyTick();
}
function initHolyPrayer(){
 $('bossModeBtn').addEventListener('click',()=>setTimerMode('boss'));
 $('trainModeBtn').addEventListener('click',()=>setTimerMode('train'));
 $('prayerStart').addEventListener('click',()=>{
  if(holyStart){holyStart=0;localStorage.removeItem('mouse_holy_start');}
  else{holyStart=Date.now();localStorage.setItem('mouse_holy_start',String(holyStart));}
  holyPrevSecond=null;holyPrevCycle=null;holyTick();
 });
 $('prayerReset').addEventListener('click',()=>{
  holyStart=Date.now();localStorage.setItem('mouse_holy_start',String(holyStart));
  holyPrevSecond=null;holyPrevCycle=null;holyTick();
 });
 $('prayerMute').addEventListener('click',()=>{
  holyMuted=!holyMuted;localStorage.setItem('mouse_holy_muted',holyMuted?'yes':'no');holyTick();
 });
 $('prayerVolume').value=String(holyVolume);
 $('prayerVolumeValue').textContent=holyVolume+'%';
 $('prayerVolume').addEventListener('input',e=>{
  holyVolume=Number(e.target.value);localStorage.setItem('mouse_holy_volume',String(holyVolume));
  $('prayerVolumeValue').textContent=holyVolume+'%';
 });
 document.addEventListener('visibilitychange',()=>{holyPrevSecond=null;holyPrevCycle=null;holyTick()});
 setTimerMode(localStorage.getItem('mouse_timer_mode')==='train'?'train':'boss');
 setInterval(holyTick,250);
}

async function init(){fetch('/loot-catalog.json').then(r=>r.ok?r.json():{}).then(data=>{lootCatalog=data||{};if(boss)renderLive()}).catch(()=>{});initEvents();initHolyPrayer();setSoundUI();setCaptainUI();try{const r=await fetch('/api/bosses');if(!r.ok)throw Error('無法讀取野王資料');bosses=(await r.json()).map(b=>({...b,image:'/'+b.id+'.png'}));boss=bosses[0];renderAll()}catch(e){toast(e.message);return}nickname=localStorage.getItem('mouse_name')||'';roomCode=localStorage.getItem('mouse_code')||'';$('nickname').value=nickname;$('roomCode').value=roomCode;if(nickname&&roomCode){if(socket.connected)join(nickname,roomCode,{automatic:true})}else if(!$('roomDialog').open)$('roomDialog').showModal();setInterval(()=>{if(boss)renderLive()},1000)}init();
