import assert from "node:assert/strict";
import { obradi, izvestaj, nedelja } from "../netlify/lib/brojac.mjs";
// Lažni store sa istim ponašanjem kao Netlify Blobs (etag + onlyIfNew/onlyIfMatch), sa zakašnjenjem da se klikovi preklope
class Lazni { m=new Map(); v=0;
  async getWithMetadata(k){ await new Promise(r=>setTimeout(r,Math.random()*5)); const e=this.m.get(k); return e?{data:e.d,etag:e.e}:null; }
  async set(k,d,o={}){ await new Promise(r=>setTimeout(r,Math.random()*5)); const e=this.m.get(k);
    if(o.onlyIfNew&&e) return {modified:false}; if(o.onlyIfMatch&&(!e||e.e!==o.onlyIfMatch)) return {modified:false};
    this.m.set(k,{d,e:"e"+(++this.v)}); return {modified:true}; }
  async list(){ return {blobs:[...this.m.keys()].map(key=>({key}))}; }
  async get(k){ return this.m.get(k)?.d ?? null; } }
const prod={deploy:{context:"production"}}, T=new Date("2027-01-05T10:00:00Z");
const post=(b,m="POST")=>new Request("https://x.test/api/preuzimanje",{method:m,body:m==="POST"?b:undefined});
let s=new Lazni;
assert.equal(nedelja(new Date("2027-01-01T00:00:00Z")),"2026-W53"); assert.equal(nedelja(T),"2027-W01");
// 25 istovremenih klikova na sr, 10 na no
const r=await Promise.all([...Array(25).fill("sr"),...Array(10).fill("no")].map(j=>obradi(post(j),prod,s,T)));
assert(r.every(x=>x.status===204),"svi 204: "+r.map(x=>x.status));
assert.equal(s.m.get("sr/2027-W01").d,"25"); assert.equal(s.m.get("no/2027-W01").d,"10");
// pogrešan jezik, GET, preview deploy
assert.equal((await obradi(post("de"),prod,s,T)).status,400);
assert.equal((await obradi(post("x".repeat(50)),prod,s,T)).status,400);
assert.equal((await obradi(post("",  "GET"),prod,s,T)).status,405);
assert.equal((await obradi(post("sr"),{deploy:{context:"deploy-preview"}},s,T)).status,204);
assert.equal(s.m.get("sr/2027-W01").d,"25","preview ne menja zbir");
// druga nedelja
await obradi(post("sr"),prod,s,new Date("2027-01-12T10:00:00Z"));
const rep=await (await izvestaj(new Request("https://x.test/api/brojac"),s)).json();
assert.deepEqual(rep.zbir,{sr:26,no:10}); assert.equal(rep.nedelje[0].nedelja,"2027-W02");
assert.equal((await izvestaj(new Request("https://x.test/api/brojac",{method:"POST",body:"a"}),s)).status,405);
console.log("OK", JSON.stringify(rep));
