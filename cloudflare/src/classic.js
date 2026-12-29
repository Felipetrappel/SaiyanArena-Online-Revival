// Unity 58.10 client transport. An isolated channel never shares simulation with 58.11.
import {DurableObject} from "cloudflare:workers";
const safe=(s,n)=>typeof s==="string" && s.length<=n && !/[<>|\x00-\x1f]/.test(s);
const int=(n,max)=>Number.isInteger(n)&&n>=0&&n<=max;
function send(p,s){try{p.ws.send(s)}catch{}}
function broadcast(r,s,except){for(const p of r.members)if(p!==except)send(p,s)}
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
  constructor(ctx,env){super(ctx,env);this.peers=new Map();this.rooms=new Map();this.next=0}
  status(){return {players:this.peers.size,rooms:this.rooms.size}}
  async fetch(req){
    const id=req.headers.get('X-Player'),name=decodeURIComponent(req.headers.get('X-Display')||''),expiry=Number(req.headers.get('X-Expires'));
    if(!id||!name||!(expiry>Date.now()))return new Response(null,{status:401});
    const old=this.peers.get(id);if(old)this.drop(old);
    if(this.peers.size>=128)return new Response(null,{status:503});
    const [client,ws]=Object.values(new WebSocketPair());
    ws.accept();
    const p={id,name,expiry,ws,n:++this.next,last:Date.now(),window:0,ops:0};
    this.peers.set(id,p);
    ws.addEventListener('close',()=>this.drop(p));ws.addEventListener('error',()=>this.drop(p));
    ws.addEventListener('message',e=>{try{this.input(p,e.data)}catch{send(p,"EInvalid")}});
    if(!this.timer)this.timer=setInterval(()=>{
      const now=Date.now();
      for(const u of this.peers.values())if(u.expiry<=now||now-u.last>32000)this.drop(u)
    },5000);
    send(p,"H"+p.n+"|"+name);
    return new Response(null,{status:101,webSocket:client})
  }
  drop(p){
    if(this.peers.get(p.id)!==p)return;
    this.peers.delete(p.id);this.leave(p);
    try{p.ws.close(1000,"bye")}catch{}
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
    r.members.delete(p);p.r=null;p.avatar=null;p.ready=false;
    if(!r.members.size)this.rooms.delete(r.id);
    else broadcast(r,"D"+p.n);
    this.changed();send(p,"Q")
  }
  input(p,s){
    if(this.peers.get(p.id)!==p)return;
    const now=Date.now();
    if(now-p.window>=1000){p.window=now;p.ops=0}
    if(++p.ops>50||typeof s!=="string"||s.length>3072||/[\r\n]/.test(s))return this.drop(p);
    p.last=now;
    let op=s[0],arg=s.slice(1),r=p.r;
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
        r={id:++this.next,args:a,members:new Set()};
        this.rooms.set(r.id,r)
      }else if(op==="J")r=this.rooms.get(Number(arg));
      else return;
      if(!r||r.members.size>=r.args[3])return send(p,"EFull");
      p.watchUntil=0;p.previous=null;r.members.add(p);p.r=r;this.changed();p.ready=false;p.respawn=0;
      return send(p,"R"+r.id+"|"+r.members.size+"|"+r.args[3])
    }
    if(op==="A"){
      p.ready=true;send(p,"A"+r.members.size+"|"+r.args[3]);
      for(const u of r.members)if(u.avatar && u!==p)send(p,u.avatar);
      return
    }
    if(!p.ready)return;
    if(op==="P"&&!p.avatar&&now>=p.respawn){
      const a=JSON.parse(arg),raw=JSON.parse(a[0]);
      const clean={};
      for(const k of ["selectedCharacterID","selectedAlternative","selectedCharacterTransformations","selectedColorID","selectedCharacterSkin"]){
        const n=raw[k]??0;
        if(!Number.isInteger(n)||n< -1||n>1024)return send(p,"EProfile");
        clean[k]=n;
      }
      clean.attributesAdicional={};
      for(const [k,v] of Object.entries(raw.attributesAdicional||{}))if(/^adicional[A-Za-z]+$/.test(k)&&Number.isFinite(v)&&v>=0&&v<=1000)clean.attributesAdicional[k]=v;
      p.avatar="P"+p.n+"|"+p.name+"|"+(int(a[2],255)?a[2]:0)+"|"+(int(a[3],255)?a[3]:0)+"|"+JSON.stringify(clean);
      for(const other of r.members)if(other.ready)send(other,p.avatar);
    }
    if(!p.avatar)return;
    if(op==="M"&&arg.length<300){
      const a=arg.split("|");
      if(a.length===8&&a.slice(0,7).every(x=>Number.isFinite(+x)&&Math.abs(+x)<100000)&&safe(a[7],128))
        broadcast(r,"M"+p.n+"|"+arg,p)
    }else if(op==="F"&&(!p.shot || now-p.shot>75)){p.shot=now;broadcast(r,"F"+p.n,p)}
    else if(op==="D"){
      p.avatar=null;p.respawn=now+1000;broadcast(r,"D"+p.n)
    }
  }
}
