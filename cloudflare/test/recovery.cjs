// node test/recovery.cjs — no network, virtual clock and fresh arena on restart.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
let now=1000000,tick;
const storage=new Map();
const kv={put:(k,v)=>storage.set(k,structuredClone(v)),delete:k=>storage.delete(k),list:()=>structuredClone(storage)};
class Socket {
 constructor(){this.events={};this.readyState=1;this.messages=[]}
 accept(){}
 addEventListener(k,f){(this.events[k]??=[]).push(f)}
 emit(k,data){for(const f of [...(this.events[k]||[])])f({data})}
 send(m){assert.equal(this.readyState,1);this.messages.push(m)}
 close(){if(this.readyState===1){this.readyState=3;this.emit('close')}}
 input(s){this.emit('message',s)}
}
const src=fs.readFileSync(__dirname+'/../src/classic.js','utf8').replace(/import .*cloudflare:workers.*;/,'').replace('export class','class');
const Arena=vm.runInNewContext(src+'\nClassicArena',{
 DurableObject:class{},Date:{now:()=>now},setInterval:f=>tick=f,clearInterval(){},setTimeout(){return 1},clearTimeout(){},
 WebSocketPair:class{constructor(){this.client=this.server=new Socket()}},
 Response:class{constructor(_,x){Object.assign(this,x)}}});
let arena;const reset=()=>arena=new Arena({storage:{kv}},{});
const expiry=now+999999;
const open=async(id,expires=expiry)=>arena.fetch({headers:new Map([['X-Player',id],['X-Display',id],['X-Expires',expires]])});
const key=id=>'X'+id.repeat(32);
const enter=async(id,room)=>{
 const s=(await open(id)).webSocket;s.input(key(id));s.input(room?'J'+room:'C'+JSON.stringify(['test','',2,2,'G','TM','A',true,false,false,0,0,'L']));
 s.input('A');s.input('P'+JSON.stringify([JSON.stringify({C:9}),0,0,0]));return s;
};
(async()=>{
 reset();
 const a=await enter('a'),p=arena.peers.get('a'),r=p.r.id;
 const b=await enter('b',r),q=arena.peers.get('b');
 assert.equal(p.r.members.size,2);
 b.input('D'+p.n);assert.equal(p.r.score[0],1);
 a.input('Tbad\nline');a.input('M'.repeat(3200));a.input(new Uint8Array(8));
 for(let i=0;i<500;i++)a.input('M1|2|3|4|1|1|1|Idle');
 assert.equal(arena.peers.get('a'),p);assert.ok(p.r);
 now+=6500;tick();assert.ok(a.messages.includes('K'));
 a.close();now+=38000;tick();
 assert.equal(p.r.members.size,2);
 assert.equal((await open('a',expiry-10)).status,409);
 const wrong=(await open('a')).webSocket;wrong.input(key('c'));assert.equal(wrong.readyState,3);
 const c=(await open('a')).webSocket;c.input(key('a'));
 assert.ok(c.messages.includes('X'+p.n+'|'+r+'|'+p.n));assert.ok(c.messages.includes('S1|0'));
 a.emit('error');a.input('Q');assert.equal(p.until,0);assert.equal(p.ws,c);
 const d=(await open('a')).webSocket;d.input(key('a'));c.emit('close');assert.equal(p.ws,d);assert.equal(p.until,0);
 assert.equal(b.messages.filter(m=>m==='Da'+p.n||m==='D'+p.n).length,0);
 reset();assert.equal(arena.rooms.get(r).members.size,2);
 for(const x of [p,q]){
  const e=(await open(x.id)).webSocket;e.input(key(x.id));
  assert.ok(e.messages.includes('X'+x.n+'|'+r+'|'+p.n));
  assert.ok(e.messages.includes('S1|0'));assert.ok(e.messages.some(m=>m.startsWith('P'+p.n+'|')));
 }
 const left=arena.peers.get('a').ws;left.input('Q');assert.equal(arena.rooms.get(r).members.size,1);
 arena.peers.get('b').ws.close();now+=89000;reset();assert.equal(arena.peers.size,1);
 now+=1100;tick();assert.equal(arena.rooms.size,0);assert.equal(storage.size,0);
 console.log('OK: malformed frames, burst, heartbeat, seats, authentication, stale socket, live replacement, full restart, Teams, avatar, leave and expiry');
})().catch(e=>{console.error(e);process.exitCode=1});
