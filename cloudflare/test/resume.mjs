import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
class Socket extends EventTarget{
  readyState=1;out=[];
  accept(){}
  send(s){assert.equal(this.readyState,1);this.out.push(s)}
  input(data){this.dispatchEvent(new MessageEvent('message',{data}))}
  close(){this.readyState=3;this.dispatchEvent(new Event("close"))}
}
let now=100000,sweep;
const context={DurableObject:class{},WebSocketPair:class{constructor(){this.a=this.b=new Socket()}},
 Response:class{constructor(_,args){Object.assign(this,args)}},Date:{now:()=>now},
 setInterval(fn){sweep=fn;return 1},clearInterval(){},setTimeout,clearTimeout};
const src=readFileSync(new URL('../src/classic.js',import.meta.url),'utf8');
vm.runInNewContext(src.replace(/^import .*$/m,'').replace('export class','class')+';this.Arena=ClassicArena',context);
const a=new context.Arena(),session='X'+'a'.repeat(32);
async function open(id,expiration=900000){return a.fetch({headers:new Headers({'X-Player':id,'X-Display':id,'X-Expires':String(expiration)})})}
const x=(await open('p')).webSocket,y=(await open('q')).webSocket;
x.input(session);assert(x.out.includes('X'));
x.input('C'+JSON.stringify(['Sala','',1,3,'O','TM','A',true,false,false,0,0,'L']));
const p=a.peers.get('p'),room=p.r;
x.input('A');y.input('J'+room.id);y.input('A');
for(const w of [x,y])w.input('P'+JSON.stringify(['{"C":1}',0,0,0]));
x.input('M1|1|0|1|1|0|0|I');
x.close();assert.equal(room.members.size,2);assert(!y.out.includes('D'+p.n));
assert.equal((await open('p',901000)).status,409);
const wrong=(await open('p')).webSocket;wrong.input('X'+'b'.repeat(32));assert.equal(wrong.readyState,3);
now+=30000;sweep();
const z=(await open('p')).webSocket;z.input(session);
assert(z.out.some(s=>s.startsWith('X'+p.n+'|'+room.id+'|')));
assert.equal(z.out.filter(s=>s.startsWith('P')).length,2);
assert(z.out.includes('S0|0'));assert.equal(room.members.size,2);
x.close();x.input('Q');assert.equal(p.ws,z);assert.equal(p.r,room);
z.input('M2|1|0|1|1|0|0|I');assert(y.out.at(-1).startsWith('M'+p.n+'|2|'));
const swap=(await open('p')).webSocket;swap.input(session);assert.equal(p.ws,swap);assert.equal(z.readyState,3);
swap.close();now+=56000;sweep();assert(!a.peers.has('p'));assert(y.out.includes('D'+p.n));
assert.equal(a.rooms.size,0);
console.log('PASS reconnect, identity, duplicate rejection, roster, score, movement, late close, expiry');
