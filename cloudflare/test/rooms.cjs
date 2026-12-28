// Run against a private Wrangler instance. Requires Node.js 24 + ws 8.
const assert=require("node:assert/strict"),{randomBytes}=require("node:crypto"),WS=require("ws");
const api="http://127.0.0.1:8913", opts={};
const rand=()=>randomBytes(4).toString("hex");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function register(){
  const name="QÁ"+rand();
  const res=await fetch(api+"/v1/register",{headers:{"Content-Type":"application/json"},method:"POST",
    body:JSON.stringify({name,password:randomBytes(24).toString("base64")})});
  assert.equal(res.status,201);const u=await res.json();assert.equal(u.name,name);return u;
}
const sockets=[];
async function open(user,br){
  const socket=new WS(api.replace("http","ws")+"/v1/play/"+br,
    {...opts,headers:{Authorization:"Bearer "+user.token},handshakeTimeout:12000});
  sockets.push(socket);
  let err=null;
  const messages=[];
  socket.on("message",s=>messages.push(JSON.parse(s)));
  socket.on("error",e=>err=e);
  const send=(t,body={})=>socket.send(JSON.stringify({t,...body}));
  const wait=async(t,check=()=>true,ms=6500)=>{
    for(const end=Date.now()+ms;Date.now()<end;){
      if(err)throw err;
      const i=messages.findIndex(m=>m.t===t && check(m));if(i>=0)return messages.splice(i,1)[0];
      await sleep(20);
    }
    throw Error("Timeout: "+t);
  };
  const hello=await wait("hello",()=>true,13500);
  assert.equal(hello.br,br);assert.equal(hello.name,user.name);
  return {send,wait,me:hello.me,socket};
}
async function test(){
  const channels=await (await fetch(api+"/v1/servers")).json();
  assert.deepEqual(channels.servers.map(s=>s.br),[1,2,3]);
  const [u,v]=await Promise.all([register(),register()]);
  console.log("PASS profiles and channels");
  try{
    for(const br of [1,2,3]){
      const a=await open(u,br),b=await open(v,br),c=await open(v,br%3+1);
      await a.wait("list");await b.wait("list");
      const name="Teste "+rand();
      a.send("create",{name,map:br-1,hero:0});
      const room=await a.wait("room");
      const hasRoom=m=>m.rooms.some(r=>r[0]===room.id&&r[1]===name);
      await b.wait("list",hasRoom);await c.wait("list");c.send("list");
      assert(!hasRoom(await c.wait("list")));c.socket.close();
      b.send("join",{id:room.id,hero:1,name:"invalido"});
      assert.equal((await b.wait("room")).players[1][1],v.name);
      await a.wait("room",m=>m.players.length===2);
      const s=await b.wait("s",m=>m.p.length===2 && m.n>30);
      a.send("i",{m:2});
      const walk=await b.wait("s",m=>m.n>s.n && m.p[0][1]>520);
      a.send("i",{m:0});
      assert(walk.p[0][1]>s.p[0][1]);
      a.send("i",{m:16});
      const damage=await b.wait("s",m=>m.n>walk.n && m.p[1][4]<100);
      assert.equal(damage.p[1][4],91);a.send("i",{m:0});
      await a.wait("s",m=>m.n>=damage.n && m.p[1][4]<100);
      if(br===1){
        for(let i=0;i<24;i++){a.send("i",{m:16});if(i%4===0)a.send("i",{m:16|4096});await sleep(200);}
        a.send("i",{m:0});
        await b.wait("s",m=>m.p[1][4]===0 && m.p[0][9]===1);
        await a.wait("s",m=>m.p[1][4]===100 && m.p[1][10]===1);
        console.log("PASS KO, respawn and score retained");
      }
      a.send("leave");
      await b.wait("room",m=>m.players.length===1);await a.wait("list",hasRoom);
      b.socket.close();
      await a.wait("list",m=>!hasRoom(m) && !m.rooms.some(r=>r[1]===name) );
      a.socket.close();
      console.log("PASS Brasil",br,"create/list/isolation/join/identity/movement/hit/leave/cleanup");
    }
  }finally{
    for(const socket of sockets)socket.close();
    for(const a of [u,v])await fetch(api+"/v1/logout",{method:"POST",headers:{Authorization:"Bearer "+a.token}});
  }
}
test().then(()=>process.exit(0)).catch(e=>{console.error(e.message);process.exit(1)});
