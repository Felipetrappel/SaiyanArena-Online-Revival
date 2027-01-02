// HTTPS accounts and authenticated real-time rooms.
import { ClassicArena as ClassicBase } from "./classic.js";
export { ArenaWorld } from "./world.js";
import { DurableObject } from "cloudflare:workers";
import { scryptSync, pbkdf2Sync, randomBytes, timingSafeEqual, createHash } from "node:crypto";
import { Buffer } from "node:buffer";

const SERVICE = "saiyan-arena-online-revival";
const formPrices=new Map(Object.entries({"9.2.1": 200, "9.3.1": 200, "14.0.3": 25, "18.0.3": 25, "19.3.1": 280, "32.1.1": 450, "46.0.4": 200, "46.0.5": 200, "0.0.5b": 200, "0.0.6b": 200, "1.0.1b": 130, "1.0.2b": 160, "1.0.3b": 190, "1.0.4b": 210, "1.1.1b": 200, "7.1.1b": 220, "9.1.1b": 200, "9.2.1b": 300, "9.3.1b": 300, "9.4.1b": 300, "19.0.3b": 230, "21.0.2b": 50, "21.0.3b": 200, "32.1.1b": 270}));
const abilityPrices=new Map(Object.entries({"z0.0.0": 100, "z0.1.0": 100, "z10.0.0": 50, "z10.1.0": 50, "z13.0.0": 100, "z19.0.0": 100, "z19.2.0": 100, "z25.0.0": 50, "z3.5.0": 100, "z46.0.0": 100, "z7.1.0": 100, "z7.2.0": 100, "z8.0.0": 50, "z9.0.0": 100, "z9.1.0": 100, "z9.2.0": 100, "z9.3.0": 100, "z9.5.0": 100}));
const SESSION_MS = 12 * 60 * 60 * 1000;
// Derive inside the Durable Object, with bounded memory per call.
const KDF = "scrypt-v1";
const SCRYPT = {N:16384, r:8, p:5, maxmem:24*1024*1024};
const MAX_BODY = 2048;
const OPTIONS = {
  "Cache-Control":"private, no-store, max-age=0",
  "X-Content-Type-Options":"nosniff",
  "Referrer-Policy":"no-referrer",
  "Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'"
};
const json = (data, status=200, extra={}) => Response.json(data,{status,headers:{...OPTIONS,...extra}});
const fail = (error,status,extra) => json({error},status,extra);
const denied = () => fail("bad_credentials",401);
const limit = () => fail("try_later",429,{"Retry-After":"60"});
const sha = s => createHash("sha256").update(s).digest("hex");

async function readFields(request) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get("content-type")||""))
    return fail("expected_json",415);
  if (!request.body || Number(request.headers.get("content-length"))>MAX_BODY) return fail("size",413);
  const reader=request.body.getReader();
  const data=new Uint8Array(MAX_BODY);
  let length=0;
  try {
    for(;;) {
      const part=await reader.read();
      if(part.done) break;
      if(length+part.value.byteLength>MAX_BODY){await reader.cancel(); return fail("size",413);}
      data.set(part.value,length);length+=part.value.byteLength;
    }
    const parsed=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(data.subarray(0,length)));
    if(!parsed || typeof parsed.name!=="string" || typeof parsed.password!=="string" ||
        Object.keys(parsed).length!==2) return fail("invalid_input",400);
    const name=parsed.name.normalize("NFKC").trim();
    const password=parsed.password;
    if(name.length<1 || name.length>10 || !/^[\p{L}\p{Nd}._ -]+$/u.test(name) ||
      !/[\p{L}\p{Nd}]/u.test(name))return fail("invalid_name",400);
    if(password.length<8 || password.length>128 || !password.trim() ||
       /[\uD800-\uDFFF]/u.test(password))return fail("invalid_password",400);
    return {name,password};
  }catch{return fail("invalid_json",400);}
  finally{data.fill(0);reader.releaseLock();}
}

// Each canonical name maps to exactly one object. No external route accepts a storage key.
// Both storage reads and writes are synchronous within this object, so concurrent
// registrations cannot both claim the same name. No plaintext password is persisted.
export class ArenaAccount extends DurableObject {
  constructor(ctx,env){super(ctx,env);this.db=ctx.storage.kv;}
    target(){const a=this.db.get("account");return a?{id:a.id,name:a.name,created:a.created,access:a.access||[]}:null;}
  owner(id,eligible){
    const owner=this.db.get("ops:owner");
    if(owner)return owner===id;
    if(!eligible)return false;
    this.db.put("ops:owner",id);
    return true;
  }
  remember(name){
    const key="nick:"+name.toLowerCase();
    if(!this.db.get(key))this.db.put(key,name);
  }
  wallet(id){
    return this.db.get("w:"+id)||{role:"",bonus:0,earned:0,chars:[]};
  }
  snapshot(w){
    return {role:w.role,bonus:w.bonus,earned:w.earned,colors:[...(w.colors||[0,0,0])]};
  }
  record(id,w,entry){
    const seq=(w.seq||0)+1;
    w.seq=seq;
    this.db.put("history:"+id+":"+seq,{...entry,seq,at:Date.now(),after:this.snapshot(w)});
    this.db.put("w:"+id,w);
  }
  manage(actor,x,target,operator){
    return this.ctx.storage.transactionSync(()=>this.change(actor,x,target,operator));
  }
  change(actor,x,target,operator){
    if(this.db.get("ops:owner")!==actor)return {error:"denied"};
    const num=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
    if(x.action==="players"){
      const cursor=x.cursor??"";
      if(typeof cursor!=="string"||cursor.length>40||(cursor&&!cursor.startsWith("nick:")))return {error:"invalid"};
      const rows=[...this.db.list({prefix:"nick:",limit:101,...(cursor?{startAfter:cursor}:{})})];
      return {names:rows.slice(0,100).map(r=>r[1]),next:rows.length>100?rows[99][0]:""};
    }
    if(x.action==="open")return {ok:true};
    if(x.action==="issue"){
      if(!num(x.amount,0,999999999)||!num(x.character,-1,46)||(!x.amount&&x.character===-1)||
       !num(x.limit,1,100000)||!num(x.days,1,365))return {error:"invalid"};
      let code;
      do{code=randomBytes(5).toString("hex").toUpperCase()}while(this.db.get("c:"+code));
      const end=Date.now()+x.days*86400000;
      this.db.put("c:"+code,{actor,end,left:x.limit,amount:x.amount,character:x.character});
      return {code,end};
    }
    if(!target)return {error:"missing"};
    const w=this.wallet(target.id);
    const before=this.snapshot(w),seq=w.seq||0;
    const money=x.action==="balance"||x.action==="diamonds";
    const edit=money||x.action==="role";
    if(edit){
      if(x.id!==target.id||x.version!==seq)return {error:"conflict"};
      if(typeof x.reason!=="string"||!x.reason.trim()||x.reason.length>100)return {error:"invalid"};
    }
    if(x.action==="tag"||x.action==="role"){
      if(!["","ADM","GM","CM","YT"].includes(x.role)||!num(x.amount,0,999999999)||
         (x.role==="CM"&&!x.amount))return {error:"invalid"};
      w.role=x.role;
      w.bonus=x.role==="ADM"?999999999:["GM","CM"].includes(x.role)?x.amount:0;
     }else if(money){
      const currency=x.action==="balance"?0:x.currency;
      if(!num(currency,0,4)||!num(x.amount,0,999999999)||!["add","subtract","set"].includes(x.mode))return {error:"invalid"};
      const funds=[w.earned,...before.colors];
      let changed=false;
      for(let i=0;i<4;i++){
        if(currency!==4&&currency!==i)continue;
        const next=x.mode==="set"?x.amount:funds[i]+(x.mode==="add"?x.amount:-x.amount);
        if(!num(next,0,999999999))return {error:"invalid"};
        if(next!==funds[i])changed=true;
        funds[i]=next;
      }
      if(!changed)return {error:"invalid"};
      w.earned=funds[0];w.colors=funds.slice(1);
    }else if(!["lookup","player"].includes(x.action))return {error:"invalid"};
    if(edit||x.action==="tag"){
      this.record(target.id,w,{actor,operator,kind:money?x.mode:"tag",before,
        reason:edit?x.reason.trim():"Painel de gestão 1.1"});
    }
    const summary={name:target.name,...this.snapshot(w)};
    if(x.action==="lookup"||x.action==="tag")return summary;
    const version=w.seq||0;
    let cursor=x.action==="player"&&x.cursor!==undefined?x.cursor:version;
    if(!num(cursor,0,version))return {error:"invalid"};
    const history=[];
    while(cursor>0&&history.length<15)history.push(this.db.get("history:"+target.id+":"+cursor--));
    return {...summary,id:target.id,created:target.created,access:target.access,version,history,cursor};
  }
  grantDefeat(id,victim,event){
    return this.ctx.storage.transactionSync(()=>{
      if(id===victim)return 0;
      const w=this.wallet(id),before=this.snapshot(w);
      const receipts=w.defeats||[];
      if(receipts.includes(event))return 0;
      const amount=10;
      const add=n=>Math.min(999999999,n+amount);
      w.earned=add(w.earned);w.colors=before.colors.map(add);
      if(w.earned===before.earned&&w.colors.every((x,i)=>x===before.colors[i]))return 0;
      w.defeats=[event,...receipts.slice(0,31)];
      this.record(id,w,{kind:"add",before,reason:"Eliminação em partida",victim,event});
      return amount;
    });
  }
  benefits(id,cmd){
    // All writes in this method share one SQLite-backed Durable Object turn.
    return this.ctx.storage.transactionSync(()=>{
      const w=this.wallet(id);
      const before=this.snapshot(w);
      let status="SYNC";
      if(cmd.startsWith("X")){
        // Monotonic debit counters per installation. Client input never grants funds.
        if(!/^X[a-f0-9]{32}(,\d{1,15}){3}$/.test(cmd))return {error:"invalid"};
        const [device,...parts]=cmd.slice(1).split(",");
        const key="debit:"+id+":"+device;
        const prior=this.db.get(key)||[0,0,0];
        const counters=parts.map(Number);
        const ack=prior.map((n,i)=>Math.max(n,counters[i]));
        if(ack.some((n,i)=>n>prior[i])){
          w.colors=before.colors.map((n,i)=>Math.max(0,n-(ack[i]-prior[i])));
          this.db.put(key,ack);
          if(w.colors.some((n,i)=>n!==before.colors[i]))this.record(id,w,{kind:"spend",before});
        }
        return {...w,status,extension:[...(w.colors||before.colors),...ack]};
      }else if(cmd.startsWith("R")){
        const code=cmd.slice(1), key="c:"+code, used="u:"+code+":"+id;
        const c=/^[A-F0-9]{10}$/.test(code)?this.db.get(key):null;
        if(!c)status="INVALID";
        else if(this.db.get(used))status="USED";
        else if(c.end<=Date.now()||c.left<=0)status="EXPIRED";
        else if(c.amount+w.earned>999999999)status="LIMIT";
        else if(!c.amount&&w.chars.includes(c.character))status="OWNED";
        else{
          w.earned+=c.amount;
          if(c.character>=0&&!w.chars.includes(c.character))w.chars.push(c.character);
          c.left--;this.db.put(key,c);this.db.put(used,Date.now());
          this.record(id,w,{kind:"redeem",character:c.character,before});
          status="OK";
        }
      }else if(cmd.startsWith("T")){
        // One durable receipt per account and form. A retry after a lost reply
        // must never deduct the same purchase again.
        const [key,amount]=cmd.slice(1).split(":");
        const price=formPrices.get(key)??abilityPrices.get(key),due=Number(amount);
        const ref="form:"+id+":"+key;
        const paid=price?this.db.get(ref):undefined;
        if(!price||!Number.isInteger(due)||due<1||due>price)status="INVALID";
        else if(paid)status="FORM:"+key+":"+paid;
        else if(w.role==="ADM"||w.bonus+w.earned<due)status="EMPTY";
        else{
          const use=Math.min(w.bonus,due);
          w.bonus-=use;w.earned-=due-use;
          this.record(id,w,{kind:"purchase",item:key,before});this.db.put(ref,due);
          status="FORM:"+key+":"+due;
        }
      }else if(cmd==="S"){
        if(w.role!=="ADM"){
          if(w.bonus>0)w.bonus--;else if(w.earned>0)w.earned--;else status="EMPTY";
          if(status!=="EMPTY")this.record(id,w,{kind:"spend",before});
        }
        if(status!=="EMPTY")status="SPENT";
      }
      return {...w,status};
    });
  }
  authenticate(create,display,password) {
    const now=Date.now();
    let account=this.db.get("account");
    if(create && account)return {error:"name_taken"};
    if(account && account.until>now)return {error:"try_later"};
    const salt=account?.salt??randomBytes(24).toString("hex");
    const bytes=Buffer.from(salt,"hex");
    let derived;
    try{
      if(!account || account.kdf===KDF)derived=scryptSync(password,bytes,32,SCRYPT);
      else if(account.rounds===600000 && !account.kdf)derived=pbkdf2Sync(password,bytes,600000,32,"sha256");
      else return {error:"storage"};
    }catch{return {error:"derivation"};}
    try {
      if(!create){
        if(!account)return {error:"bad_credentials"};
        if(!timingSafeEqual(derived,Buffer.from(account.verifier,"hex"))){
          if(now-account.start>=60000){account.start=now;account.misses=0;}
          if(++account.misses>=6)account.until=now+60000;
          this.db.put("account",account);
          return {error:"bad_credentials"};
        }
      } else {
        account={id:crypto.randomUUID(),name:display,created:now,salt,kdf:KDF,
          verifier:derived.toString("hex"),sessions:[]};
      }
      account.misses=0;account.start=now;account.until=0;
      const key=randomBytes(32).toString("hex");
      const expires=now+SESSION_MS;
      account.sessions=account.sessions.filter(s=>s.expires>now).slice(-3);
      account.sessions.push({hash:sha(key),expires});
      account.access=[now,...(account.access||[])].slice(0,10);
      this.db.put("account",account);
      return {id:account.id,name:account.name,key,expires};
    }finally{derived.fill(0);}
  }
  session(key,revoke,forPanel=false) {
    const a=this.db.get("account");
    if(!a)return null;
    const digest=sha(key),now=Date.now();
    const valid=a.sessions.find(s=>s.expires>now && s.hash===digest);
    if(!valid)return null;
    if(revoke){a.sessions=a.sessions.filter(s=>s!==valid && s.expires>now);this.db.put("account",a);}
    const profile={id:a.id,name:a.name,expires:valid.expires};
    if(forPanel)profile.eligible=Number.isSafeInteger(a.created)&&a.created<=panelCutoff&&sha(a.name.toLowerCase())===panelAccount;
    return profile;
  }
}

async function route(request,env){
  const url=new URL(request.url);
  if(url.protocol!=="https:" && !["localhost","127.0.0.1","[::1]"].includes(url.hostname))return fail("https_only",403);
  if(url.search&&!(url.pathname==="/health"&&url.search==="?panel=1.1"))return fail("no_query",400);
  const path=url.pathname;
  if(path==="/health"){
    if(!["GET","HEAD"].includes(request.method))return fail("method",405,{Allow:"GET, HEAD"});
    const ready=!!(env.ACCOUNTS && env.AUTH_LIMIT && env.SIGNUP_LIMIT && env.WORLDS && env.CLASSIC && env.PLAY_LIMIT);
    const body={service:SERVICE,client:"58.11",revision:15,resumeSeconds:90,killDimas:10,teams:1,killFeed:1,directory:1,diamonds:4,records:1,panel:"1.1",status:ready?"ok":"unavailable",accounts:ready?"v1":"off",multiplayer:ready?"ws-v1":"off",channels:[1,2,3]};
    return request.method==="HEAD"?new Response(null,{status:ready?200:503,headers:OPTIONS}):json(body,ready?200:503);
  }
  const classic=path.startsWith("/v1/classic/");
  const play=/^\/v1\/(?:classic|play)\/([123])$/.exec(path);
  const world=n=>env.WORLDS.get(env.WORLDS.idFromName("br-v1:"+n),{locationHint:"sam"});
  if(path==="/v1/servers" && request.method==="GET"){
    return json({servers:await Promise.all([1,2,3].map(async br=>({br,...await world(br).status()})))});
  }
  const register=path==="/v1/register";
  const login=path==="/v1/login";
  const me=path==="/v1/me";
  const logout=path==="/v1/logout";
  const ops=path==="/v1/ops";
  if(!ops && !play && !register && !login && !me && !logout)return fail("not_found",404);
  const allowed=me||play?"GET":"POST";
  if(request.method!==allowed)return fail("method",405,{Allow:allowed});
  const ip=request.headers.get("CF-Connecting-IP")||"local";
  if(!(await (play?env.PLAY_LIMIT:env.AUTH_LIMIT).limit({key:"sa:"+ip})).success)return limit();
  if(register || login) {
    const info=await readFields(request);
    if(info instanceof Response)return info;
    if(register && !(await env.SIGNUP_LIMIT.limit({key:"new:"+ip})).success)return limit();
    const slot=env.ACCOUNTS.idFromName("v1:"+info.name.toLowerCase());
    const result=await env.ACCOUNTS.get(slot).authenticate(register,info.name,info.password);
    if(result.error==="name_taken")return fail("name_taken",409);
    if(result.error==="try_later")return limit();
    if(result.error==="derivation" || result.error==="storage")
      return fail("temporarily_unavailable",503,{"Retry-After":"30","X-Arena-Stage":result.error});
    if(result.error)return denied();
    const {id,name,key,expires}=result;
    await ledger(env).remember(name).catch(()=>{});
    return json({id,name,token:slot.toString()+"."+key,expires},register?201:200);
  }
  const auth=/^Bearer ([a-f0-9]{64})\.([a-f0-9]{64})$/.exec(request.headers.get("authorization")||"");
  if(!auth)return denied();
  let slot;
  try{slot=env.ACCOUNTS.idFromString(auth[1]);}catch{return denied();}
  const profile=await env.ACCOUNTS.get(slot).session(auth[2],logout,ops);
  if(!profile)return denied();
  if(me||play)await ledger(env).remember(profile.name).catch(()=>{});
  if(ops){
    if(!/^application\/json/i.test(request.headers.get("content-type")||"")||
       !(Number(request.headers.get("content-length"))>0&&Number(request.headers.get("content-length"))<=2048))return fail("invalid",400);
    let x;try{x=await request.json();}catch{return fail("invalid",400);}
    if(!x||typeof x.action!=="string")return fail("invalid",400);
    const db=ledger(env);
    if(!await db.owner(profile.id,x.action==="open"&&profile.eligible===true))return fail("denied",403);
    let target=null;
    if(["lookup","tag","player","balance","diamonds","role"].includes(x.action)){
      if(typeof x.nick!=="string")return fail("invalid",400);
      target=await env.ACCOUNTS.get(env.ACCOUNTS.idFromName("v1:"+x.nick.normalize("NFKC").trim().toLowerCase())).target();
    }
    if(target)await db.remember(target.name);
    const result=await db.manage(profile.id,x,target,profile.name);
    return json(result,result.error==="conflict"?409:result.error?400:200);
  }
  if(play){
    if(request.headers.get("Upgrade")?.toLowerCase()!=="websocket")return fail("use_websocket",426);
    // Never forward a client-supplied player ID or the session key to the room.
    const arena=classic?env.CLASSIC.get(env.CLASSIC.idFromName("classic-v1:"+play[1]),{locationHint:"sam"}):world(play[1]);
    return arena.fetch("https://arena/"+play[1],{headers:{
      Upgrade:"websocket","X-Player":profile.id,"X-Display":encodeURIComponent(profile.name),
      "X-Expires":String(profile.expires)
    }});
  }
  return logout?json({ok:true}):json(profile);
}

export default {
  async fetch(request,env) {
    try{return await route(request,env);}
    catch{return fail("temporarily_unavailable",503,{"Retry-After":"30"});}
  }
};

const panelAccount="f865b3efa93357f9dd5f2a0f5000243acb4ec93b59e57edf1a52dd7302d289f9";
const panelCutoff=1798556675000;
const ledger=env=>env.ACCOUNTS.get(env.ACCOUNTS.idFromName("rewards-v1"));
const colors={ADM:"FF8A16",GM:"FFDF14",CM:"32DD60",YT:"FF3434"};
export class ClassicArena extends ClassicBase{
  constructor(ctx,env){super(ctx,env);this.bindings=env;}
  creditDefeat(killer,victim){
    const event=crypto.randomUUID(),room=killer.r;
    const award=async()=>{
      for(let attempt=0;attempt<2;attempt++){
        try{
          const amount=await ledger(this.bindings).grantDefeat(killer.id,victim.id,event);
          if(amount&&this.peers.get(killer.id)===killer&&killer.r===room)killer.ws.send("Y"+amount);
          return;
        }catch{if(attempt)console.error("Reward commit failed",event);}
      }
    };
    this.ctx.waitUntil(award());
  }
  input(p,s){
    if(typeof s!=="string"||!s.startsWith("B"))return super.input(p,s);
    if(this.peers.get(p.id)!==p||p.expiry<=Date.now()||s.length>(s.startsWith("BX")?82:32))return;
    const now=Date.now();
    if(!p.btime||now-p.btime>=60000){p.btime=now;p.bcount=0;}
    if(++p.bcount>60)return;
    if(!p.attemptAt||now-p.attemptAt>=60000){p.attemptAt=now;p.attempts=0;}
    if(s.startsWith("BR")&&++p.attempts>8){p.ws.send("ZLIMIT");return;}
    p.last=now;
    p.sync=(p.sync||Promise.resolve()).then(async()=>{
      if(this.peers.get(p.id)!==p)return;
      const w=await ledger(this.bindings).benefits(p.id,s.slice(1));
      if(this.peers.get(p.id)!==p)return;
      p.originalName=p.originalName||p.name;
      p.name=w.role?"<color=#"+colors[w.role]+">["+w.role+"]</color> "+p.originalName:p.originalName;
      if(w.error){p.ws.send("ZERROR");return;}
      p.ws.send(["B"+w.status,w.role,w.bonus,w.earned,w.chars.join(","),...(w.extension||[])].join("|"));
    }).catch(()=>{try{p.ws.send("ZERROR")}catch{}});
  }
}

