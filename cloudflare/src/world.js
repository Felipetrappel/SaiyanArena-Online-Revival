import {DurableObject} from "cloudflare:workers";

// One authority per channel.  Coordinates are measured from the floor upwards.
// Only input masks cross the trust boundary. A player can't submit hits or positions.
const CAP=6, WIDTH=1160, MAX_ROOMS=20, MAX_CONNECTIONS=160;
const LEFT=1,RIGHT=2,JUMP=4,HIT=8,SHOT=16,CHARGE=32,BLOCK=64,FORM=128,
      SUPER=256,WAVE=512,DASH=1024,HEAL=2048,ENERGY=4096,STAMINA=8192;
const MAPS=[
  [[160,322,72],[490,670,105],[838,1000,72]],
  [[84,260,88],[280,438,163],[494,666,80],[722,880,163],[900,1076,88]],
  [[155,355,85],[377,557,157],[603,783,157],[805,1005,85]]
];
const clamp=(v,l,h)=>Math.max(l,Math.min(v,h));
const send=(peer,m)=>{try{peer.socket.send(typeof m==="string"?m:JSON.stringify(m));}catch{}};
const error=(p,message)=>send(p,{t:"error",message});
function spawn(p,tick,slot) {
  const x=[508,652,330,830,130,1030][slot];
  Object.assign(p,{x,y:0,vx:0,vy:0,face:x<580?1:-1,hp:100,ki:75,st:100,
    action:0,lock:0,cool:0,form:0,block:false,hurt:0,jumps:2,respawn:0,
    protectedUntil:tick+30,mask:0,pressed:0,beans:[0,0,0]});
}
function hit(room,p,owner,amount){
  const t=room.tick;
  if(!p.hp || p.protectedUntil>t || owner===p)return;
  if(p.block && p.st>=8){p.st-=8;amount=Math.ceil(amount*.16);}
  else p.hurt=t+5;
  p.hp=Math.max(0,p.hp-amount);
  if(!p.hp){p.respawn=t+75;p.deaths++;owner.kills++;p.mask=p.pressed=0;}
}
function attack(room,p,kind) {
  const t=room.tick;
  const cost=[0,0,6,28,40][kind];
  if(p.ki<cost || (kind===1 && p.st<5))return;
  p.ki-=cost;
  p.protectedUntil=0;
  p.action=kind;
  p.lock=t+[0,7,7,13,17][kind];
  p.cool=t+[0,10,10,24,30][kind];
  if(kind===1){
    p.st-=5;
    for(const other of room.players){
      const d=p.face*(other.x-p.x);
      if(d>=-10 && d<=57 && Math.abs(other.y-p.y)<46)
        hit(room,other,p,p.form?17:12);
    }
  } else {
    const velocity=[0,0,14,18,21][kind];
    room.shots.push({id:++room.idCounter,x:p.x+p.face*18,y:p.y+21,v:p.face*velocity,kind,
      power:Math.round([0,0,9,23,34][kind]*(p.form?1.22:1)),owner:p,age:0});
  }
}
function advance(room,p,now){
  const tick=room.tick;
  if(!p.hp){
    if(tick>=p.respawn)spawn(p,tick,Math.floor(Math.random()*CAP));
    return;
  }
  if(now-p.inputTime>800)p.mask=p.pressed=0;
  const edge=p.pressed,mask=p.mask|edge;
  p.pressed=0;
  if(p.lock<=tick)p.action=0;
  p.block=!!(mask&BLOCK && p.st>1 && !p.action);
  const charge=!!(mask&CHARGE && !p.block && !p.action);
  const dir=(mask&RIGHT?1:0)-(mask&LEFT?1:0);
  if(dir && p.action!==5)p.face=dir;
  if(!p.block && !charge){
    if(edge&JUMP && p.jumps>0 && p.st>=6){
      p.vy=12.9;p.jumps--;p.st-=6;
    }
    if(edge&FORM && (p.form || p.ki>=20)){p.form^=1;if(p.form)p.ki-=10;}
    if(!p.action && p.cool<=tick){
      if(edge&DASH && p.st>=16){p.st-=16;p.lock=tick+6;p.action=5;p.cool=tick+10;}
      else if(mask&WAVE)attack(room,p,4);
      else if(mask&SUPER)attack(room,p,3);
      else if(mask&HIT)attack(room,p,1);
      else if(mask&SHOT)attack(room,p,2);
    }
  }
  const stats=["hp","ki","st"];
  for(let i=0;i<3;i++)if((edge&(HEAL<<i)) && p.beans[i]<=tick && p[stats[i]]<99.99){
    p[stats[i]]=Math.min(100,p[stats[i]]+35);p.beans[i]=tick+600;
  }
  p.ki=clamp(p.ki+(charge?1.4:p.form?-.12:.085),0,100);
  if(!p.ki)p.form=0;
  p.st=clamp(p.st+(p.block?-.16:.36),0,100);
  p.vx=p.action===5?p.face*15:charge?0:dir*(p.block?2:p.form?6.15:5.45);
  p.x=clamp(p.x+p.vx,16,WIDTH-16);
  p.vy=Math.max(-14,p.vy-.70);
  let y=p.y+p.vy;
  if(p.vy<=0){
    for(const [a,b,h] of MAPS[room.map])if(p.x>=a && p.x<=b && p.y>=h && y<=h){y=h;p.vy=0;p.jumps=2;}
    if(y<=0){y=0;p.vy=0;p.jumps=2;}
  }
  p.y=Math.min(y,325);
  if(p.y===325)p.vy=0;
  p.pose=p.hurt>tick?8:p.block?7:charge?6:p.action;
}
function step(room,now){
  room.tick++;
  for(const p of room.players)advance(room,p,now);
  room.shots=room.shots.filter(b=>{
    b.x+=b.v;b.age++;
    if(b.x<0 || b.x>WIDTH || b.age>75)return false;
    for(const p of room.players){
      if(!p.hp || p===b.owner || Math.abs(p.y+21-b.y)>[0,0,25,31,34][b.kind] || Math.abs(p.x-b.x)>[0,0,20,25,30][b.kind])continue;
      hit(room,p,b.owner,b.power);return false;
    }
    return true;
  });
  if(room.tick%2===0){
    const snapshot=JSON.stringify({t:"s",n:room.tick,p:Array.from(room.players,p=>[
      p.num,Math.round(p.x),Math.round(p.y),p.face,Math.ceil(p.hp),Math.ceil(p.ki),Math.ceil(p.st),
      p.pose||0,p.form,p.kills,p.deaths,Math.max(0,p.respawn-room.tick),p.vx,Math.round(p.vy),
      ...p.beans.map(deadline=>Math.ceil(Math.max(0,deadline-room.tick)/30)),p.protectedUntil>room.tick?1:0]),
      b:room.shots.map(b=>[b.id,Math.round(b.x),Math.round(b.y),b.v,b.kind,b.owner.hero])});
    for(const p of room.players)send(p,snapshot);
  }
}
export class ArenaWorld extends DurableObject {
  constructor(ctx,env){
    super(ctx,env);
    this.peers=new Map();this.rooms=new Map();this.counter=0;
  }
  status(){return {online:this.peers.size,rooms:this.rooms.size,capacity:CAP};}
  async fetch(request){
    const id=request.headers.get("X-Player"),name=decodeURIComponent(request.headers.get("X-Display")||"");
    const expiry=Number(request.headers.get("X-Expires"));
    if(!id || !name || !(expiry>Date.now()))return new Response(null,{status:401});
    const old=this.peers.get(id);
    if(old)this.disconnect(old,4001,"other session");
    if(this.peers.size>=MAX_CONNECTIONS)return new Response(null,{status:503});
    const [client,socket]=Object.values(new WebSocketPair());
    const now=Date.now();
    socket.accept();
    const p={id,name,socket,expiry,num:++this.counter,seen:now,start:now,count:0,room:null,lastOp:0};
    this.peers.set(id,p);
    socket.addEventListener("message",e=>this.input(p,e.data));
    socket.addEventListener("close",()=>this.disconnect(p));
    socket.addEventListener("error",()=>this.disconnect(p));
    if(!this.sweep)this.sweep=setInterval(()=>{
      const time=Date.now();
      for(const player of this.peers.values()){
        if(time>=player.expiry)this.disconnect(player,4003,"expired");
        else if(time-player.seen>25000)this.disconnect(player,4000,"timeout");
      }
    },5000);
    send(p,{t:"hello",br:Number(new URL(request.url).pathname.slice(1)),me:p.num,name});
    send(p,this.listing());
    return new Response(null,{status:101,webSocket:client});
  }
  listing(){
    return JSON.stringify({t:"list",online:this.peers.size,rooms:Array.from(this.rooms.values(),r=>
      [r.key,r.name,r.map,r.players.size,CAP])});
  }
  notify(){
    const msg=this.listing();
    for(const p of this.peers.values())if(!p.room)send(p,msg);
  }
  roster(r){
    const message=JSON.stringify({t:"room",id:r.key,name:r.name,map:r.map,platforms:MAPS[r.map],
      players:Array.from(r.players,p=>[p.num,p.name,p.hero])});
    for(const p of r.players)send(p,message);
  }
  disconnect(p,code=1000,reason="bye"){
    if(this.peers.get(p.id)!==p)return;
    this.peers.delete(p.id);
    if(p.room)this.leave(p);
    try{p.socket.close(code,reason);}catch{}
    if(!this.peers.size){clearInterval(this.sweep);this.sweep=null;}
  }
  leave(p){
    const r=p.room;
    if(!r)return;
    p.room=null;
    r.players.delete(p);
    r.shots=r.shots.filter(b=>b.owner!==p);
    if(!r.players.size)this.rooms.delete(r.key);else this.roster(r);
    if(!this.rooms.size){clearInterval(this.game);this.game=null;}
    this.notify();
  }
  input(p,raw){
    if(this.peers.get(p.id)!==p)return;
    const now=Date.now();
    if(now-p.start>=1000){p.start=now;p.count=0;}
    if(++p.count>80 || typeof raw!=="string" || raw.length>384)return this.disconnect(p,4008,"limit");
    let msg;
    try{msg=JSON.parse(raw);}catch{return;}
    p.seen=now;
    if(msg?.t==="i"){
      const mask=msg.m;
      if(p.room && p.hp && Number.isInteger(mask) && mask>=0 && mask<16384){
        p.pressed|=mask&~p.mask;p.mask=mask;p.inputTime=now;
      }
      return;
    }
    if(msg?.t==="ping")return send(p,{t:"pong"});
    if(msg?.t==="leave"){this.leave(p);return;}
    if(p.room)return;
    if(now-p.lastOp<150)return error(p,"Toque novamente.");
    p.lastOp=now;
    if(msg?.t==="list")return send(p,this.listing());
    if(!Number.isInteger(msg?.hero) || msg.hero<0 || msg.hero>=4)return error(p,"Escolha um personagem.");
    let r;
    if(msg.t==="create"){
      if(this.rooms.size>=MAX_ROOMS)return error(p,"Canal lotado. Escolha outro Brasil.");
      const name=typeof msg.name==="string"?msg.name.normalize("NFKC").trim():"";
      if(!/^[\p{L}\p{Nd} ._-]{1,18}$/u.test(name) || !/[\p{L}\p{Nd}]/u.test(name))return error(p,"Escolha um nome de até 18 letras ou números.");
      if(!Number.isInteger(msg.map)||!MAPS[msg.map])return error(p,"Escolha um mapa.");
      for(const room of this.rooms.values())if(room.name.toLowerCase()===name.toLowerCase())return error(p,"Já existe uma sala com esse nome.");
      r={name,key:crypto.randomUUID(),map:msg.map,players:new Set(),shots:[],tick:0,idCounter:0};
      this.rooms.set(r.key,r);
    }else if(msg.t==="join"){
      r=this.rooms.get(msg.id);
      if(!r)return error(p,"A sala já encerrou.");
      if(r.players.size>=CAP)return error(p,"A sala está cheia.");
    }else return;
    p.room=r;p.hero=msg.hero;p.kills=p.deaths=0;
    spawn(p,r.tick,r.players.size);
    r.players.add(p);
    this.roster(r);this.notify();
    if(!this.game)this.game=setInterval(()=>{
      const time=Date.now();
      for(const room of this.rooms.values())step(room,time);
    },33);
  }
}
