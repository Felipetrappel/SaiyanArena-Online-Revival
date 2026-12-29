// HTTPS accounts and authenticated real-time rooms.
export { ClassicArena } from "./classic.js";
export { ArenaWorld } from "./world.js";
import { DurableObject } from "cloudflare:workers";
import { scryptSync, pbkdf2Sync, randomBytes, timingSafeEqual, createHash } from "node:crypto";
import { Buffer } from "node:buffer";

const SERVICE = "saiyan-arena-online-revival";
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
      this.db.put("account",account);
      return {id:account.id,name:account.name,key,expires};
    }finally{derived.fill(0);}
  }
  session(key,revoke) {
    const a=this.db.get("account");
    if(!a)return null;
    const digest=sha(key),now=Date.now();
    const valid=a.sessions.find(s=>s.expires>now && s.hash===digest);
    if(!valid)return null;
    if(revoke){a.sessions=a.sessions.filter(s=>s!==valid && s.expires>now);this.db.put("account",a);}
    return {id:a.id,name:a.name,expires:valid.expires};
  }
}

async function route(request,env){
  const url=new URL(request.url);
  if(url.protocol!=="https:" && !["localhost","127.0.0.1","[::1]"].includes(url.hostname))return fail("https_only",403);
  if(url.search)return fail("no_query",400);
  const path=url.pathname;
  if(path==="/health"){
    if(!["GET","HEAD"].includes(request.method))return fail("method",405,{Allow:"GET, HEAD"});
    const ready=!!(env.ACCOUNTS && env.AUTH_LIMIT && env.SIGNUP_LIMIT && env.WORLDS && env.PLAY_LIMIT);
    const body={service:SERVICE,client:"58.11",revision:3,status:ready?"ok":"unavailable",accounts:ready?"v1":"off",multiplayer:ready?"ws-v1":"off",channels:[1,2,3]};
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
  if(!play && !register && !login && !me && !logout)return fail("not_found",404);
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
    return json({id,name,token:slot.toString()+"."+key,expires},register?201:200);
  }
  const auth=/^Bearer ([a-f0-9]{64})\.([a-f0-9]{64})$/.exec(request.headers.get("authorization")||"");
  if(!auth)return denied();
  let slot;
  try{slot=env.ACCOUNTS.idFromString(auth[1]);}catch{return denied();}
  const profile=await env.ACCOUNTS.get(slot).session(auth[2],logout);
  if(!profile)return denied();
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
