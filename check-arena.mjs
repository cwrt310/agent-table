// node --test check-arena.mjs · SQLite 仅驻内存，模型调用全部由本文件应答。
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openArena} from './arena.mjs';
import {providers, providerVersion} from './model-participants.mjs';

const six = [1,2,3,4,5,6];
const settings = {AGENT_TABLE_MODELS:JSON.stringify(six.map(n=>({
  id:'m'+n, model:'m'+n, baseURL:'https://fake.invalid/v1'
})))};
const models = await Promise.all(providers(settings).map(async p=>({
  type:'model', id:p.id, version:await providerVersion(p)
})));

async function game(t,seats,answer) {
  const id=randomUUID(), host=randomUUID(), calls=[];
  const handle=openArena(':memory:',()=>settings,async (_,req)=>{
    const {messages,model}=JSON.parse(req.body);
    const view=JSON.parse(messages[1].content);
    calls.push({view,messages,model});
    const action=await answer(view);
    if(action instanceof Response)return action;
    return Response.json({choices:[{message:{content:JSON.stringify(action)}}]});
  });
  t.after(()=>handle.close());
  async function api(key,op,status=200) {
    const res=await handle(new Request('https://test.invalid/api/arena?id='+id,{
      headers:key?{'X-Arena-Key':key}:{},
      ...(op?{method:'POST',body:JSON.stringify({id,requestId:randomUUID(),...op})}:{})
    }));
    const data=await res.json();
    assert.equal(res.status,status,data.error);
    return data;
  }
  const start=await api(host,{action:'create',seats});
  const step=(v,extra={},status)=>api(host,{action:'step',stepId:v.stepId,...extra},status);
  return {api,host,start,step,calls};
}

test('本地六席从首夜走到终局，发言和开票可核，终局才有完整回放',async t=>{
  const {start,step,calls}=await game(t,six.map(()=>({type:'bot'})));
  let v=start;
  for(let i=0;v.phase!=='over' && i<45;i++){
    assert.deepEqual(v.replay,[]);
    assert.ok(v.players.filter(p=>p.alive).every(p=>!('role' in p)));
    const next=await step(v);
    assert.notEqual(next.stepId,v.stepId);
    assert.equal(next.lastError,null);
    v=next;
  }
  assert.equal(v.phase,'over');
  assert.ok(['shadow','good','draw'].includes(v.winner));
  assert.deepEqual(v.players.map(p=>p.role).sort(),['guard','seer','shadow','shadow','villager','villager']);
  assert.deepEqual(v.events.filter(e=>e.day===1 && e.type==='speech').map(e=>e.seat),six);
  assert.equal(v.events.find(e=>e.type==='vote').votes.length,6);
  assert.equal(v.replay[0].kind,'inspect');
  assert.equal(calls.length,0);
});

test('本人和五个助手分席，旁观无私讯，末票前保密，平手只加投一次',async t=>{
  const seats=six.map(n=>n===1?{type:'human'}:{type:'agent',token:randomUUID()});
  const {api,host,start,step}=await game(t,seats);
  const key=n=>n===1?host:seats[n-1].token;
  const play=(n,v,data,status)=>api(key(n),{action:'play',stepId:v.stepId,...data},status);
  const views=await Promise.all(six.map(n=>api(key(n))));
  const observer=await api();
  assert.equal(observer.self,null);
  assert.equal(observer.turn,null);
  assert.ok(!('waiting' in observer));
  assert.ok(views.every((v,i)=>v.self.seat===i+1 && v.players.every(p=>!('role' in p))));
  const seer=views.find(v=>v.self.role==='seer');
  const target=views.find(v=>v.self.role==='shadow').self.seat;
  for(const {self} of views){
    const allies=views.filter(v=>v.self.role==='shadow' && v.self!==self).map(v=>v.self.seat);
    assert.deepEqual(self.allies,self.role==='shadow'?allies:[]);
  }
  const resting=views.filter(v=>v.self.seat!==1 && v!==seer);
  assert.deepEqual(views.filter(v=>v.turn?.kind==='inspect'),[seer]);
  assert.deepEqual(views.filter(v=>v.turn?.kind==='rest'),resting);
  if(seer.self.seat!==1)assert.equal(start.turn,null);
  await step(start,{},409);
  await api(null,{action:'play',stepId:start.stepId,kind:'inspect',target},403);
  const partial=await play(seer.self.seat,start,{kind:'inspect',target});
  assert.equal(partial.turn,null);
  assert.deepEqual(partial.self.checks,[]);
  await play(seer.self.seat,start,{kind:'rest'},409);
  for(const seat of resting){
    assert.deepEqual(await api(),observer);
    await play(seat.self.seat,start,{kind:'rest'});
  }
  const dawn=await api(key(seer.self.seat));
  assert.deepEqual(dawn.self.checks,[{day:1,target,shadow:true}]);
  assert.deepEqual((await api(key(target))).self.checks,[]);
  let v=await api();
  for(const n of six){
    assert.equal(v.speaker,n);
    v=await play(n,v,{kind:'speak',text:n+'号先听大家说。'});
  }
  for(const runoff of [false,true]){
    const before=await api();
    assert.equal(before.runoff,runoff);
    if(runoff)assert.deepEqual(before.targets,[1,2]);
    await play(1,before,{kind:'vote',target:1},409);
    for(const n of six){
      v=await play(n,before,{kind:'vote',target:n%2+1});
      if(n!==6)assert.deepEqual(await api(),before);
      if(n===1)await play(n,before,{kind:'vote',target:2},409);
    }
  }
  assert.equal(v.day,2);
  assert.equal(v.phase,'night');
  assert.equal(v.events.at(-1).type,'skip');
  assert.ok(v.players.every(p=>p.alive));
  await api(host,{action:'takeover',stepId:v.stepId,seat:2});
  await api(key(2),null,403);
});

test('首夜单个助手总是待回应；回执未齐不天亮，托管最后一名静默助手后无需空转',async t=>{
  t.mock.method(Math,'random',()=>0.999);
  for(const n of [3,4]){
    const token=randomUUID();
    const {start,api,step}=await game(t,six.map(i=>i===n?{type:'agent',token}:{type:i===1?'human':'bot'}));
    assert.equal(start.waiting,true);
    assert.equal(start.turn,null);
    assert.equal((await api(token)).turn.kind,n===3?'inspect':'rest');
    await step(start,{},409);
  }
  const seats=six.map(()=>({type:'agent',token:randomUUID()}));
  const {start,host,api}=await game(t,seats);
  for(const n of six.slice(0,-1)){
    const op={action:'play',stepId:start.stepId,requestId:randomUUID(),
      ...(n===3?{kind:'inspect',target:1}:{kind:'rest'})};
    const partial=await api(seats[n-1].token,op);
    assert.deepEqual(await api(seats[n-1].token,op),partial);
    assert.deepEqual(await api(host),start);
  }
  const dawn=await api(host,{action:'takeover',stepId:start.stepId,seat:6});
  assert.equal(dawn.phase,'speak');
  assert.equal(dawn.speaker,1);
  assert.deepEqual((await api(seats[2].token)).self.checks,[{day:1,target:1,shadow:true}]);
  await api(seats[5].token,null,403);
});

test('混合局仅互换助手和策略的身份，房主看到相同的夜间进度，静默模型零调用',async t=>{
  let index=0, swap=false;
  t.mock.method(Math,'random',()=>swap&&++index===3?0.6:0.999);
  const token=randomUUID();
  const seats=[{type:'human'},models[1],{type:'agent',token},...six.slice(3).map(()=>({type:'bot'}))];
  const before=[];
  for(swap of [false,true]){
    const {api,host,start,step,calls}=await game(t,seats);
    const a=await api(token);
    assert.equal(a.turn.kind,swap?'rest':'inspect');
    await api(token,{action:'play',stepId:start.stepId,kind:a.turn.kind,...(swap?{}:{target:1})});
    const v=await api(host);
    assert.equal(v.phase,'night');
    assert.equal(v.waiting,false);
    const {id,...visible}=v;
    before.push(visible);
    await step(v,{},409);
    assert.equal((await step(v,{allowModels:true})).phase,'speak');
    assert.equal(calls.length,0);
  }
  assert.deepEqual(before[0],before[1]);
});

test('模型调用需确认，同一请求和并发推进都只执行一次',async t=>{
  const sent=Promise.withResolvers(), release=Promise.withResolvers();
  const {start,step,calls}=await game(t,models,async v=>{
    sent.resolve();
    await release.promise;
    return {target:v.turn.options[0]};
  });
  await step(start,{},409);
  assert.equal(calls.length,0);
  const op={requestId:randomUUID(),allowModels:true};
  const first=step(start,op);
  await Promise.race([sent.promise,first]);
  assert.equal((await step(start,op)).busy,true);
  await step(start,{allowModels:true},409);
  release.resolve();
  const dawn=await first;
  assert.equal(dawn.phase,'speak');
  assert.deepEqual(await step(start,op),dawn);
  await step(start,{allowModels:true},409);
  await step(start,{...op,retry:true},409);
  assert.equal(calls.length,1);
});

test('模型只收本席投影，缺票与守卫无效回执仅重试缺席，夜间不偷看',async t=>{
  // 固定洗牌，1、2 号潜影，3 号观星者，4 号守卫。
  t.mock.method(Math,'random',()=>0.999);
  let rejectVote=true, rejectGuard=true;
  const {start,step,calls,api}=await game(t,models,v=>{
    switch(v.turn.kind){
      case 'inspect': return {target:v.day===1?2:1};
      case 'speak': return {text:'我想听听其他人的意见。'};
      case 'vote':
        if(v.self.seat===4 && rejectVote){rejectVote=false; return new Response(null,{status:503});}
        return {target:v.self.seat===2?1:2};
      case 'attack': return {target:6};
      case 'guard':
        if(rejectGuard){rejectGuard=false; return {target:99};}
        return {target:6};
    }
  });
  const run=(v,retry=false)=>step(v,{allowModels:true,retry});
  let v=start;
  for(let i=0;i<7;i++)v=await run(v);
  assert.equal(v.phase,'vote');
  for(const action of ['vote','guard']){
    const before=await api(), first=calls.length;
    const partial=await run(v);
    assert.ok(partial.lastError);
    assert.deepEqual(await api(),before);
    await step(partial,{allowModels:true},409);
    const sealed=calls.length;
    assert.equal(sealed-first,action==='vote'?6:3);
    v=await run(partial,true);
    assert.equal(v.lastError,null);
    assert.equal(calls.length,sealed+1);
    const original=calls.slice(first,sealed).find(c=>c.view.self.seat===4);
    assert.equal(original.view.turn.kind,action);
    assert.deepEqual(calls.at(-1),original);
  }
  assert.equal(v.phase,'speak');
  assert.equal(v.events.at(-1).type,'peace');
  assert.equal(v.events.find(e=>e.type==='vote').votes.length,6);
  for(const {view,model,messages} of calls){
    assert.equal(model,'m'+view.self.seat);
    assert.deepEqual(messages.map(m=>m.role),['system','user']);
    assert.deepEqual(view.replay,[]);
    assert.ok(view.players.every(p=>!p.alive || !('role' in p)));
    const checked=view.self.role==='seer' && !(view.phase==='night' && view.day===1);
    assert.deepEqual(view.self.checks,checked?[{day:1,target:2,shadow:true}]:[]);
    assert.ok(view.events.every(e=>!['guard','attack','inspect'].includes(e.type)));
    for(const k of ['actions','bindings','keys','owner','job','receipts'])assert.ok(!(k in view));
  }
});

test('托管无关席位不能消除失败模型的重试确认',async t=>{
  const {start,step,api,host,calls}=await game(t,models,()=>new Response(null,{status:503}));
  const failed=await step(start,{allowModels:true});
  assert.ok(failed.lastError);
  const other=calls[0].view.self.seat===1?2:1;
  const after=await api(host,{action:'takeover',stepId:failed.stepId,seat:other});
  await step(after,{allowModels:true},409);
  const bot=await api(host,{action:'takeover',stepId:failed.stepId,seat:calls[0].view.self.seat});
  assert.equal((await step(bot)).phase,'speak');
  assert.equal(calls.length,1);
});
