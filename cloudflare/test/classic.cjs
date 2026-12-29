const WS=require("ws"),crypto=require('crypto'),assert=require("node:assert/strict");
const api="http://127.0.0.1:8913/v1/";
async function auth(){
 const r=await fetch(api+"register",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:"QA"+crypto.randomBytes(4).toString("hex"),password:crypto.randomBytes(18).toString("hex")})});assert.equal(r.status,201);return (await r.json()).token;
}
async function open(token,br){
 const socket=new WS(api.replace('http','ws')+"classic/"+br,{headers:{Authorization:"Bearer "+token}});
 let q=[];socket.on('message',b=>q.push(b.toString()));
 const get=async op=>{for(let i=0;i<300;i++){
 let n=q.findIndex(x=>x.startsWith(op));if(n>=0)return q.splice(n,1)[0].slice(1);
 await new Promise(done=>setTimeout(done,12));}throw Error("timeout "+op)};
 const id=(await get("H")).split("|")[0];
 return {id,get,send:s=>socket.send(s),close:()=>socket.close()};
}
(async()=>{
 const [x,y]=await Promise.all([auth(),auth()]);
 for(let br=1;br<=3;br++){
 const a=await open(x,br),b=await open(y,br),c=await open(x,br%3+1);
 const name="Teste "+br;
 const props=[name,"",0,6,"G","F","A",true,false,false,0,0,"L"];
 a.send("C"+JSON.stringify(props));
 const id=(await a.get("R")).split("|")[0];a.send("A");await a.get("A");
 c.send("LOpen");assert.deepEqual(JSON.parse(await c.get("L")),[]);c.close();
 b.send("LOpen");const l=JSON.parse(await b.get("L"));assert.equal(l[0].groupID,+id);assert.equal(l[0].roomName,name);
 b.send("J"+id);await b.get("R");b.send("A");await b.get("A");
 a.send("P"+JSON.stringify([JSON.stringify({selectedCharacterID:0}),0,0,0]));await a.get('P');assert((await b.get("P")).startsWith(a.id+"|"));
 a.send("M3|4|0|1|100|0|0|Idle");assert.equal(await b.get("M"),a.id+"|3|4|0|1|100|0|0|Idle");
 a.send("F");assert.equal(await b.get("F"),a.id);
 a.send("D");assert.equal(await b.get("D"),a.id);
 a.send("Q");await a.get("Q");b.send("Q");await b.get("Q");
 a.send("LOpen");assert.deepEqual(JSON.parse(await a.get("L")),[]);
 a.close();b.close();console.log("PASS classic BR",br);
 }
 for(let token of [x,y])await fetch(api+"logout",{method:"POST",headers:{Authorization:"Bearer "+token}});
})().catch(e=>{console.error(e);process.exit(1)});
