// Unity 58.10 client transport. An isolated channel never shares simulation with 58.11.
import {DurableObject} from "cloudflare:workers";
const safe=(s,n)=>typeof s==="string" && s.length<=n && !/[<>|\x00-\x1f]/.test(s);
const int=(n,max)=>Number.isInteger(n)&&n>=0&&n<=max;
const GRACE=90000;
function send(p,s){try{if(!p.until)p.ws.send(s)}catch{}}
function broadcast(r,s,except){for(const p of r.members)if(p!==except)send(p,s)}
function scores(r){return "S"+r.score[0]+"|"+r.score[1]}
function avatar(p,u){
  if(u.team)send(p,"I"+u.n+"|T"+u.team);
  send(p,u.avatar);
}
function props(r){
  const [roomName,,roomMap,roomMaxPlayers,roomGameMode,roomMatch,roomCharacterType,roomCanFly,roomGadgets,roomOozaru,,,roomGameType]=r.args;
  const room={roomName,roomPassword:"",roomMap,roomMaxPlayers,roomGameMode,roomMatch,roomCharacterType,roomCanFly,roomGadgets,roomOozaru,roomGameType,groupID:r.id,roomCurrentPlayers:r.members.size,roomApostaValue:0,roomDiamondType:0};
  // Unity's RoomProps uses explicit JsonProperty aliases. Keep descriptive
  // names for other consumers and derive both formats from the same snapshot.
  return {...room,N:room.roomName,P:room.roomPassword,GM:room.roomGameMode,
    MT:room.roomMatch,CT:room.roomCharacterType,M:room.roomMap,ID:room.groupID,
    MP:room.roomMaxPlayers,CP:room.roomCurrentPlayers,CF:room.roomCanFly,
    G:room.roomGadgets,O:room.roomOozaru,GT:room.roomGameType,
    V:room.roomApostaValue,DT:room.roomDiamondType};
}
export class ClassicArena extends DurableObject{
  constructor(ctx,env){super(ctx,env);this.peers=new Map();this.rooms=new Map();this.next=0;
    this.db=ctx.storage?.kv;
    if(!this.db)return;
    const now=Date.now();
    for(const [key,row] of this.db.list({prefix:"resume:"})){
      const {id,args,score,members,saved}=row;
      const r={id,args,score,members:new Set(),saved};
      for(const member of members){
        const until=Math.min(member.expiry,member.until||Math.min(now+GRACE,saved+GRACE+30000));
        if(until<=now||this.peers.has(member.id))continue;
        const p={...member,r,until,ws:null,last:saved,window:0,ops:0};
        this.peers.set(p.id,p);r.members.add(p);
        this.next=Math.max(this.next,p.n,id);
      }
      if(r.members.size)this.rooms.set(id,r);else this.db.delete(key);
    }
    if(this.peers.size)this.watch();
  }
  save(r){
    if(!this.db)return;
    // Persist only resumable seats. Never serialize sockets, promises or account tokens.
    const members=[];
    for(const p of r.members)if(p.resume&&p.ready){
      const {id,n,name,originalName,expiry,resume,until,team,ready,spawned,avatar,motion,respawn}=p;
      members.push({id,n,name,originalName,expiry,resume,until,team,ready,spawned,avatar,motion,respawn});
    }
    const key="resume:"+r.id;
    r.saved=Date.now();
    if(!members.length){this.db.delete(key);return}
    this.db.put(key,{id:r.id,args:r.args,score:r.score,saved:r.saved,members});
  }
  watch(){
    if(this.timer)return;
    this.timer=setInterval(()=>{
      const now=Date.now();
      for(const u of this.peers.values()){
        if(u.expiry<=now || (u.until && now>=u.until))this.drop(u);
        else if(!u.until && now-u.last>60000)this.detach(u,u.ws);
        else if(!u.until && u.ready && now-u.last<15000)send(u,"K");
      }
      for(const r of this.rooms.values())if(now-(r.saved||0)>=30000)this.save(r);
    },5000);
  }
  status(){return {players:this.peers.size,rooms:this.rooms.size}}
  async fetch(req){
    const id=req.headers.get('X-Player'),name=decodeURIComponent(req.headers.get('X-Display')||''),expiry=Number(req.headers.get('X-Expires'));
    if(!id||!name||!(expiry>Date.now()))return new Response(null,{status:401});
    const old=this.peers.get(id);
    // A second socket may resume only the same authenticated game session.
    if(old?.r && old.ready && old.resume && old.expiry>Date.now() && (!old.until||old.until>Date.now())){
      if(old.expiry!==expiry || old.probing)return new Response(null,{status:409});
      const [client,ws]=Object.values(new WebSocketPair());
      ws.accept();
      old.probing=ws;
      const reject=()=>{
        if(old.probing!==ws)return;
        old.probing=null;clearTimeout(timer);
        try{ws.close(1008,"resume required")}catch{}
      };
      const timer=setTimeout(reject,6000);
      ws.addEventListener("error",reject);ws.addEventListener("close",reject);
      ws.addEventListener("message",e=>{
        if(old.probing!==ws)return;
        if(this.peers.get(id)!==old||!old.r||!old.ready||old.expiry<=Date.now()||
           (old.until&&old.until<=Date.now())||e.data!==old.resume)return reject();
        clearTimeout(timer);old.probing=null;
        const former=old.ws;
        old.ws=ws;old.until=0;old.last=Date.now();old.snapshotAt=0;old.window=0;old.ops=0;
        this.save(old.r);
        this.listen(old,ws);
        try{former?.close(1000,"replaced")}catch{}
        const alive=[...old.r.members].filter(u=>u.avatar).map(u=>u.n);
        send(old,"X"+old.n+"|"+old.r.id+"|"+alive.join(","));
        if(old.avatar)avatar(old,old);
        this.input(old,"W");
      });
      return new Response(null,{status:101,webSocket:client});
    }
    if(old?.r && !old.until && old.ws.readyState===1 && old.expiry>Date.now())
      return new Response(null,{status:409});
    if(old)this.drop(old);
    if(this.peers.size>=128)return new Response(null,{status:503});
    const [client,ws]=Object.values(new WebSocketPair());
    ws.accept();
    const p={id,name,expiry,ws,n:++this.next,last:Date.now(),window:0,ops:0};
    this.peers.set(id,p);
    this.listen(p,ws);
    this.watch();
    send(p,"H"+p.n+"|"+name);
    return new Response(null,{status:101,webSocket:client})
  }
  listen(p,ws){
    const lost=()=>this.detach(p,ws);
    ws.addEventListener("close",lost);ws.addEventListener("error",lost);
    ws.addEventListener("message",e=>{
      if(p.ws!==ws||p.until||this.peers.get(p.id)!==p)return;
      try{this.input(p,e.data)}catch{send(p,"EInvalid")}
    });
  }
  detach(p,ws){
    if(this.peers.get(p.id)!==p||p.ws!==ws||p.until)return;
    if(!p.resume||!p.ready||!p.r||p.expiry<=Date.now())return this.drop(p);
    p.until=Math.min(Date.now()+GRACE,p.expiry);
    this.save(p.r);
    try{ws.close(1001,"reconnect")}catch{}
  }
  drop(p){
    if(this.peers.get(p.id)!==p)return;
    this.peers.delete(p.id);this.leave(p);
    try{p.ws?.close(1000,"bye")}catch{}
    if(!this.peers.size){clearInterval(this.timer);this.timer=null}
  }
  publicList(){
    return "L"+JSON.stringify(Array.from(this.rooms.values()).filter(r=>r.members.size>0&&r.members.size<r.args[3]).reverse().map(props));
  }
  changed(){
    if(this.notifyTimer)return;
    this.notifyTimer=setTimeout(()=>{
      this.notifyTimer=null;
      const now=Date.now(),data=this.publicList();
      for(const peer of this.peers.values()){
        if(!peer.r&&peer.watchUntil>now&&peer.expiry>now&&peer.previous!==data){
          peer.previous=data;send(peer,data);
        }
      }
    },75);
  }
  leave(p){
    const r=p.r;if(!r)return;
    r.members.delete(p);p.r=null;p.avatar=null;p.motion=null;p.ready=false;
    if(!r.members.size)this.rooms.delete(r.id);
    else broadcast(r,"D"+p.n);
    this.save(r);this.changed();send(p,"Q")
  }
  input(p,s){
    if(this.peers.get(p.id)!==p)return;
    const now=Date.now();
    if(now-p.window>=1000){p.window=now;p.ops=0}
    if(typeof s!=="string"||s.length>3072||/[\r\n]/.test(s))return;
    // Do not evict players on a burst of queued movement after a network stall.
    if(++p.ops>160)return;
    if(p.ops>50&&(s[0]==="M"||s[0]==="F"))return;
    p.last=now;
    let op=s[0],arg=s.slice(1),r=p.r;
    if(op==="X"&&!r&&!p.resume&&/^X[0-9a-f]{32}$/.test(s)){
      p.resume=s;return send(p,"X");
    }
    if(op==="K")return send(p,"K");
    if(op==="Q")return this.leave(p);
    if(!r){
      if(op==="U"){p.watchUntil=0;p.previous=null;return}
      if(op==="L"){
        const open=arg==="Open";
        p.watchUntil=open?now+7500:0;
        if(p.listAt&&now-p.listAt<150&&p.lastTab===arg)return;
        p.lastTab=arg;
        p.listAt=now;
        p.previous=open?this.publicList():"L[]";
        return send(p,p.previous)
      }
      if(op==="C"){
        const a=JSON.parse(arg);
        if(!Array.isArray(a)||a.length!==13||!safe(a[0],32)||!a[0].trim()||a[1]||
            !int(a[2],63)||!int(a[3],32)||a[3]<1||![4,5,6,12].every(i=>safe(a[i],32))||
            ![7,8,9].every(i=>typeof a[i]==="boolean")||a[10]>0||this.rooms.size>=28)return send(p,"EOpen");
        r={id:++this.next,args:a,members:new Set(),score:a[5]==="TM"?[0,0]:null};
        this.rooms.set(r.id,r)
      }else if(op==="J")r=this.rooms.get(Number(arg));
      else return;
      if(!r||r.members.size>=r.args[3])return send(p,"EFull");
      p.team=0;p.spawned=false;p.lastAttack=0;p.shot=0;
      if(r.score){
        let balance=0;
        for(const u of r.members)balance+=u.team===1?1:-1;
        p.team=balance<=0?1:2;
      }
      p.watchUntil=0;p.previous=null;r.members.add(p);p.r=r;this.changed();p.ready=false;p.respawn=0;
      return send(p,"R"+r.id+"|"+r.members.size+"|"+r.args[3])
    }
    if(op==="A"||op==="W"&&p.ready){
      if(op==="A"&&!p.ready){
        p.ready=true;this.save(r);send(p,"A"+r.members.size+"|"+r.args[3]);
        // Announce once per room admission, never on roster refresh or respawn.
        for(const peer of r.members)if(peer.ready)send(peer,"N"+p.name);
      }else if(now-(p.snapshotAt||0)<1500)return;
      p.snapshotAt=now;
      if(r.score)send(p,scores(r));
      for(const u of r.members)if(u.avatar&&u!==p){
        avatar(p,u);
        if(u.motion)send(p,u.motion);
      }
      return
    }
    if(!p.ready)return;
    if(op==="T"){
      // Use the authenticated name and server-issued tag, never a client nickname.
      const body=arg.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g," ")
        .replaceAll("<","‹").replaceAll(">","›").trim();
      if(!body||body.length>160||p.expiry<=now)return;
      if(!p.chatAt||now-p.chatAt>=3000){p.chatAt=now;p.chatCount=0}
      if(++p.chatCount>5)return;
      for(const peer of r.members)if(peer.ready)send(peer,"T"+p.name+"|"+body);
      return
    }
    if(op==="P"&&!p.avatar&&now>=p.respawn){
      const a=JSON.parse(arg),raw=JSON.parse(a[0]);
      if(!raw||typeof raw!=="object"||Array.isArray(raw))return send(p,"EProfile");
      // Unity PlayerProperties and AttributesAdicional have explicit JsonProperty names.
      const clean={AT:{}};
      for(const [k,key] of Object.entries({C:"selectedCharacterID",A:"selectedAlternative",T:"selectedCharacterTransformations",Cr:"selectedColorID",S:"selectedCharacterSkin"})){
        const n=raw[k]??raw[key]??0;
        if(!Number.isInteger(n)||n< -1||n>1024)return send(p,"EProfile");
        clean[k]=n;
      }
      const stats=raw.AT??raw.attributesAdicional??{};
      for(const [k,key] of Object.entries({DA:"adicionalDamage",DE:"adicionalDefense",KI:"adicionalKi",KIB:"adicionalKiBlast",SP:"adicionalSpeed",ESP:"adicionalEspecialSpeed"})){
        const v=stats[k]??stats[key]??0;
        clean.AT[k]=Number.isFinite(v)&&v>=0&&v<=1000?v:0;
      }
      p.motion=null;
      p.spawned=true;
      p.avatar="P"+p.n+"|"+p.name+"|"+(int(a[2],255)?a[2]:0)+"|"+(int(a[3],255)?a[3]:0)+"|"+JSON.stringify(clean);
      this.save(r);
      for(const other of r.members)if(other.ready)avatar(other,p);
    }
    if(!p.avatar)return;
    if(op==="M"&&arg.length<300){
      const a=arg.split("|");
      if(a.length===8&&a.slice(0,7).every(x=>Number.isFinite(+x)&&Math.abs(+x)<100000)&&safe(a[7],128)){
        const packet="M"+p.n+"|"+arg;
        if(a[7].startsWith("CO"))p.lastAttack=now;
        if(packet===p.motion&&now-p.motionAt<550&&!a[7].startsWith("CO"))return;
        p.motion=packet;p.motionAt=now;
        for(const u of r.members)if(u!==p&&u.ready)send(u,p.motion);
      }
    }else if(op==="F"&&(!p.shot || now-p.shot>75)){p.lastAttack=p.shot=now;broadcast(r,"F"+p.n,p)}
    else if(op==="D"){
      // A death retires this spawn once. Disconnects and resets never score.
      p.avatar=null;p.motion=null;p.respawn=now+1000;
      const killer=/^[1-9]\d{0,9}$/.test(arg)?[...r.members].find(u=>u.n===Number(arg)):null;
      if(killer&&killer!==p&&killer.ready&&killer.spawned&&(!r.score||killer.team!==p.team)){
        if(r.score)r.score[killer.team-1]++;
        if(killer.expiry>now&&p.expiry>now&&killer.lastAttack&&now-killer.lastAttack<=12000)
          this.creditDefeat?.(killer,p);

        for(const u of r.members)if(u.ready){
          if(r.score)send(u,scores(r));
          send(u,"V"+(killer.originalName||killer.name)+"|"+(p.originalName||p.name));
        }
      }
      this.save(r);broadcast(r,"D"+p.n)
    }
  }
}

