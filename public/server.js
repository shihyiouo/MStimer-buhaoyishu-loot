'use strict';
const express=require('express'),http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {Server}=require('socket.io');
const app=express(),server=http.createServer(app),io=new Server(server,{pingTimeout:30000,pingInterval:25000});
const bosses=require('./bosses.json'),bossMap=new Map(bosses.map(x=>[x.id,x]));
const dir=process.env.DATA_DIR||path.join(__dirname,'data');fs.mkdirSync(dir,{recursive:true});
const file=path.join(dir,'rooms.json');let rooms={};try{rooms=JSON.parse(fs.readFileSync(file,'utf8'))}catch{}
let timer;function save(){clearTimeout(timer);timer=setTimeout(()=>{try{const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(rooms));fs.renameSync(tmp,file)}catch(e){console.error('儲存失敗',e.message)}},150)}
const hash=p=>crypto.scryptSync(String(p),'mouse-timer-captain',64).toString('hex');
// CAPTAIN_PIN is required for captain access. On first local run, create a private file outside public/.
const captainFile=path.join(dir,'captain-secret.txt');
let captainPin=process.env.CAPTAIN_PIN;
if(!captainPin){try{captainPin=fs.readFileSync(captainFile,'utf8').trim()}catch{captainPin=crypto.randomBytes(9).toString('base64url');fs.writeFileSync(captainFile,captainPin,{mode:0o600});console.log('首次啟動隊長管理密碼（請妥善保管）：'+captainPin)}}
const captainHash=hash(captainPin);
const captainAuthorized=s=>s.data.captain===true;
const eventId=()=>crypto.randomUUID();

function room(c){const r=rooms[c];if(!r)return null;r.timers||={};r.standby||={};r.logs||=[];r.ranges||={};return r}
function online(c){return [...new Set([...(io.sockets.adapter.rooms.get(c)||[])].map(id=>io.sockets.sockets.get(id)?.data?.name).filter(Boolean))]}
function members(c){return [...(io.sockets.adapter.rooms.get(c)||[])].map(id=>{const s=io.sockets.sockets.get(id);return s?.data?.name?{id,name:s.data.name}:null}).filter(Boolean)}
function state(c){const r=room(c);return {members:members(c),timers:r.timers,standby:r.standby,logs:r.logs.slice(0,100),ranges:r.ranges,users:online(c),code:c,serverNow:Date.now()}}
function publish(c){if(room(c))io.to(c).emit('state',state(c))}
function ack(fn,data){if(typeof fn==='function')fn(data)}
function error(fn,msg){ack(fn,{ok:false,error:msg})}
function target(d){return bossMap.has(d?.boss)&&Number.isInteger(Number(d?.ch))&&Number(d.ch)>=1&&Number(d.ch)<=60}
function log(r,n,action,b,ch){r.logs.unshift({at:Date.now(),name:n,action,boss:b,ch:Number(ch)});r.logs=r.logs.slice(0,100)}
app.use(express.static(path.join(__dirname,'public')));app.get('/api/bosses',(_q,res)=>res.json(bosses));
io.on('connection',s=>{
 s.on('join',(d,fn)=>{
  const code=String(d?.code||'').trim(),name=String(d?.name||'').trim().slice(0,20);
  if(!/^[0-9]{6}$/.test(code)||!name)return error(fn,'請輸入暱稱及 6 位數房間通行碼');
  let r=room(code);let created=false;
  if(!r){r=rooms[code]={timers:{},standby:{},logs:[],ranges:{}};created=true;save()}
  const old=s.data.code;if(old)s.leave(old);s.data={code,name,captain:false};s.join(code);
  ack(fn,{ok:true,code,created,captain:false,state:state(code)});publish(code);if(old&&old!==code)publish(old);
 });
 s.on('action',(d,fn)=>{
  const code=s.data.code;if(!code||!room(code))return error(fn,'請先加入房間');if(!target(d))return error(fn,'頻道或野王錯誤');
  const r=room(code),ch=Number(d.ch),k=d.boss+':'+ch,now=Date.now();
  if(d.type==='clear'){if(!captainAuthorized(s))return error(fn,'只有隊長能清除紀錄，請先進行隊長驗證');delete r.timers[k];delete r.standby[k];log(r,s.data.name,'恢復待機',d.boss,ch)}
  else if(d.type==='toggle'){
   if(r.timers[k]){delete r.timers[k];delete r.standby[k];log(r,s.data.name,'取消擊殺紀錄',d.boss,ch)}
   else{r.timers[k]={at:now,by:s.data.name,readyNotified:false};delete r.standby[k];log(r,s.data.name,'擊殺',d.boss,ch);io.to(code).emit('kill-sound',{id:eventId(),boss:d.boss,ch,by:s.data.name})}
  }
  else if(['kill','backfill','respawn'].includes(d.type)){
   let at=d.type==='kill'?now:Number(d.at);
   if(!Number.isFinite(at)||at>now+60000||at<now-7*86400000)return error(fn,'補登時間須在最近 7 天內');
   if(d.type==='respawn'){const b=bossMap.get(d.boss),range=r.ranges[d.boss]||b;at-=range.min*60000}
   r.timers[k]={at,by:s.data.name,readyNotified:at+(r.ranges[d.boss]?.min||bossMap.get(d.boss).min)*60000<=now};delete r.standby[k];log(r,s.data.name,d.type==='kill'?'擊殺':d.type==='respawn'?'補登重生時間':'補登死亡時間',d.boss,ch);
  }else return error(fn,'未知操作');
  save();publish(code);if(d.type==='kill')io.to(code).emit('kill-sound',{id:eventId(),boss:d.boss,ch,by:s.data.name});ack(fn,{ok:true});
 });
 s.on('standby',(d,fn)=>{const code=s.data.code;if(!room(code)||!target(d))return error(fn,'請先加入房間');const r=room(code),k=d.boss+':'+Number(d.ch);if(!r.timers[k])return error(fn,'請先登記擊殺才能待命');const arr=r.standby[k]||[],yes=!arr.includes(s.data.name);r.standby[k]=yes?[...arr,s.data.name]:arr.filter(n=>n!==s.data.name);log(r,s.data.name,yes?'待命':'取消待命',d.boss,d.ch);save();publish(code);ack(fn,{ok:true})});
  // Server-authorized, room-scoped kick. No permanent ban.
  s.on('captain-kick',(d,fn)=>{
   const code=s.data.code;
   if(!code||!room(code))return error(fn,'請先加入房間');
   if(!captainAuthorized(s))return error(fn,'只有隊長可以踢除玩家');
   const id=typeof d?.id==='string'?d.id:'';
   const victim=io.sockets.sockets.get(id);
   if(!victim||victim.data.code!==code||!victim.rooms.has(code))return error(fn,'玩家已離開此房間');
   if(victim.id===s.id)return error(fn,'不能踢除自己');
   if(victim.data.captain)return error(fn,'不能踢除其他已驗證的隊長');
   const name=victim.data.name;
   victim.emit('room-kicked',{message:'你已被隊長移出房間，可重新輸入房間碼加入'});
   victim.leave(code);
   victim.data.code='';victim.data.captain=false;
   ack(fn,{ok:true,name});
   publish(code);
  });
 s.on('range',(d,fn)=>{const code=s.data.code;if(!room(code)||!bossMap.has(d?.boss))return error(fn,'資料錯誤');if(!captainAuthorized(s))return error(fn,'只有隊長能修改重生時間');const min=Number(d.min),max=Number(d.max);if(!Number.isInteger(min)||!Number.isInteger(max)||min<1||max<min||max>10080)return error(fn,'重生時間不正確');room(code).ranges[d.boss]={min,max};save();publish(code);ack(fn,{ok:true})});
 s.on('captain-login',(d,fn)=>{if(!s.data.code)return error(fn,'請先加入房間');const supplied=hash(String(d?.pin||''));if(!crypto.timingSafeEqual(Buffer.from(supplied,'hex'),Buffer.from(captainHash,'hex')))return error(fn,'隊長管理密碼不正確');s.data.captain=true;ack(fn,{ok:true});s.emit('captain-status',{captain:true})});
 s.on('disconnect',()=>{if(s.data.code)publish(s.data.code)});
});
// 每個房間、每隻王、每個頻道進入最早可能重生時間時，只發一次提示。
setInterval(()=>{
 const now=Date.now();let dirty=false;
 for(const [code,r] of Object.entries(rooms)){
  if(!r.timers)continue;
  for(const [key,t] of Object.entries(r.timers)){
   if(!t||t.readyNotified)continue;
   const sep=key.lastIndexOf(':'),id=key.slice(0,sep),ch=Number(key.slice(sep+1));
   const b=bossMap.get(id);if(!b)continue;
   const min=r.ranges?.[id]?.min??b.min;
   if(now>=t.at+min*60000){t.readyNotified=true;dirty=true;
    // 避免伺服器重啟後對數小時前的倒數補放音效。
    if(now-(t.at+min*60000)<12000)io.to(code).emit('ready-sound',{id:eventId(),boss:id,ch});
   }
  }
 }
 if(dirty)save();
},1000);
server.listen(Number(process.env.PORT)||3000,()=>console.log('不好意鼠野王計時器啟動，port '+(process.env.PORT||3000)));
