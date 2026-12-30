import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {newGame, move, pending, project, takeover} from './arena-engine.mjs';
import {botMove, modelMessages} from './arena-strategy.mjs';
import {providers, providerVersion} from './model-participants.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const uuid = value => typeof value==='string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
const nicknames = ['青岚','白芷','闻舟','南枝','照野','行云'];
const fail = (message,status=400)=>{throw Object.assign(Error(message),{status})};
const reply = (body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const stepId = s => [s.day,s.phase,s.order[0]||0,s.targets.length?'runoff':'first'].join('-');
const running = g => !!g.job && Date.now()-g.job.time<90000;
const external = p => p.type==='human'||p.type==='agent';
const waiting = s => pending(s).some(n=>external(s.players[n-1]));
const actor = (g,key) => {
  if(!key)return {host:false,seat:0};
  const hash=digest(key);
  if(hash===g.owner)return {host:true,seat:g.state.players.find(p=>p.type==='human')?.seat||0};
  const i=g.keys.indexOf(hash);
  if(i<0)fail('本局未识别该席位，可能已改为托管。',403);
  return {host:false,seat:i+1};
};

function projection(g,key) {
  const {host,seat}=actor(g,key);
  const s=g.state;
  // A seat and a spectator never receive the job, the list of pending
  // night actions, or anybody else's invitation or private observation.
  return {...project(s,seat),id:g.id,stepId:stepId(s),host,
    ...(host?{waiting:waiting(s),busy:running(g),uncertain:!!g.job&&!running(g),
      lastError:g.lastError||null}:{}),substitutions:g.substitutions};
}

async function selectedProvider(spec,settings) {
  const p=providers(settings).find(x=>x.id===spec.id);
  if(!p || await providerVersion(p)!==spec.version)
    fail('模型配置已变化，请刷新大厅后重新选人，或让本地策略接替。',409);
  if(p.apiKeyEnv&&!settings[p.apiKeyEnv])fail('该模型未配置所需的环境变量。',409);
  return p;
}

async function prepare(op,key,getSettings) {
  if(!uuid(key)||!Array.isArray(op.seats)||op.seats.length!==6)fail('请配置六个席位。');
  const keys=[],bindings=[],seats=[],names=new Set(),models=new Set();
  const settings=op.seats.some(x=>x?.type==='model')?await getSettings():null;
  for(const [i,x] of op.seats.entries()){
    const type=x?.type;
    let name;
    keys.push(null);bindings.push(null);
    if(type==='human')name='玩家';
    else if(type==='bot')name=nicknames[i];
    else if(type==='agent'){
      if(!uuid(x.token)||x.token===key||keys.includes(digest(x.token)))fail('每名助手须使用不同的入场码。');
      keys[i]=digest(x.token);
      name='助手'+(i+1);
    }else if(type==='model'){
      if(models.has(x.id))fail('同一模型配置每局只可占一个席位。');
      const p=await selectedProvider(x,settings);
      models.add(p.id);
      bindings[i]={id:p.id,version:x.version};
      name=p.label;
    }else fail('请选择正确的参赛方式。');
    if(names.has(name))fail('本局署名重复，请调整参赛席位。');
    names.add(name);
    seats.push({type,name});
  }
  return {id:op.id,created:new Date().toISOString(),owner:digest(key),keys,bindings,
    state:newGame(seats),substitutions:[],receipts:{}};
}

async function ask(binding,view,settings,send) {
  const p=await selectedProvider(binding,settings);
  const res=await send(p.endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(45000),
    headers:{'Content-Type':'application/json',...(p.apiKeyEnv?{Authorization:'Bearer '+settings[p.apiKeyEnv]}:{})},
    body:JSON.stringify({model:p.model,stream:false,max_tokens:400,messages:modelMessages(view)})});
  if(!res.ok)throw Error();
  const msg=(await res.json())?.choices?.[0]?.message?.content;
  if(typeof msg!=='string'||msg.length>3000)throw Error();
  const answer=JSON.parse(msg.trim().replace(/^```(?:json)?\s*|\s*```$/gi,''));
  return {kind:view.turn.kind,target:answer?.target,text:answer?.text};
}

// A separate file, connection and transaction scope. This module never reads a meeting.
export function openArena(file,getSettings,send=fetch) {
  const db=new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout=4000; CREATE TABLE IF NOT EXISTS games (id TEXT PRIMARY KEY, created TEXT NOT NULL, summary TEXT NOT NULL, data TEXT NOT NULL)');
  const read=db.prepare('SELECT data FROM games WHERE id=?');
  const save=db.prepare('INSERT INTO games VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET summary=excluded.summary,data=excluded.data');
  const load=id=>{const row=read.get(id);return row?JSON.parse(row.data):null};
  function commit(g){
    const {phase,day,winner,players}=g.state;
    const summary={id:g.id,created:g.created,phase,day,winner,names:players.map(p=>p.name)};
    save.run(g.id,g.created,JSON.stringify(summary),JSON.stringify(g));
  }
  function atomic(fn){
    db.exec('BEGIN IMMEDIATE');
    try{const out=fn();db.exec('COMMIT');return out}
    catch(e){db.exec('ROLLBACK');throw e}
  }

  async function post(op,key){
    if(!uuid(op?.id)||!uuid(op.requestId))fail('对局和请求需要独立的 UUID。');
    const {id,requestId:rid}=op;
    const hash=digest(JSON.stringify([key,op]));
    const fresh=op.action==='create'&&!load(id)?await prepare(op,key,getSettings):null;
    // Reserve a step before network I/O. A retry observes the current state;
    // a different request cannot make the same paid move concurrently.
    const booked=atomic(()=>{
      const g=load(id);
      if(!g){
        if(!fresh)fail('找不到这局游戏。',404);
        fresh.receipts[rid]=hash;
        commit(fresh);
        return {result:projection(fresh,key)};
      }
      if(g.receipts[rid]){
        if(g.receipts[rid]!==hash)fail('该编号已用于其他操作。',409);
        return {result:projection(g,key)};
      }
      if(op.action==='create')fail('对局已存在。',409);
      const s=g.state,who=actor(g,key);
      if(s.phase==='over'||stepId(s)!==op.stepId)fail('回合已改变，请刷新局面。',409);
      if(running(g))fail('正在等本轮模型回复，请稍后刷新。',409);
      if(g.job&&op.action!=='takeover'&&!op.retry)fail('上次调用结果未知，请先确认是否重试。',409);
      g.receipts[rid]=hash;
      if(op.action==='play'){
        if(!who.seat)fail('旁观不能代替玩家出手。',403);
        try{move(s,who.seat,op)}catch(e){fail(e.message,409)}
      }else if(who.host&&op.action==='takeover'){
        const p=s.players.find(x=>x.seat===op.seat);
        if(!p?.alive||!['agent','model'].includes(p.type))fail('该席位不可托管。');
        g.substitutions.push({seat:p.seat,day:s.day,name:p.name});
        g.keys[p.seat-1]=null;g.bindings[p.seat-1]=null;
        takeover(s,p.seat);p.name='代打'+p.seat;
        // Replacing an unrelated seat must not lift a failed provider's retry gate.
        if(!pending(s).some(n=>g.bindings[n-1])){g.lastError=null;g.job=null}
      }else if(who.host&&op.action==='step'){
        if(waiting(s))fail('正在等真人或外接助手行动。',409);
        const turns=pending(s).map(n=>({seat:n,view:project(s,n),binding:g.bindings[n-1]}));
        if(turns.some(t=>t.binding)&&op.allowModels!==true)fail('本阶段需要你明确同意调用模型。',409);
        if(g.lastError&&!op.retry)fail('上次未收到有效回复，请先确认是否重试。',409);
        g.job={rid,time:Date.now()};g.lastError=null;
        commit(g);
        return {turns};
      }else fail('此操作限本局创建者。',403);
      // Resolve local skills in the same response as the last agent's night
      // check-in. Needing one extra click would reveal who had a skill.
      if(op.stepId.includes('-night-')&&s.phase==='night'&&!waiting(s)&&
          !s.players.some(p=>p.type==='model'&&p.alive)&&
          s.players.some(p=>p.type==='agent'&&p.alive)){
        for(const n of pending(s)){
          const view=project(s,n);
          move(s,n,{kind:view.turn.kind,...botMove(view)});
        }
      }
      commit(g);
      return {result:projection(g,key)};
    });
    if(booked.result)return booked.result;

    const needsProvider=booked.turns.some(x=>x.binding&&x.view.turn.kind!=='rest');
    const settings=needsProvider?await Promise.resolve().then(getSettings).catch(()=>null):null;
    const actions=await Promise.allSettled(booked.turns.map(async ({view,binding})=>{
      if(view.turn.kind==='rest')return {kind:'rest'};
      return binding?ask(binding,view,settings,send):{...botMove(view),kind:view.turn.kind};
    }));
    return atomic(()=>{
      const g=load(id);
      if(g.job?.rid!==rid)fail('回合已由另一请求接续。',409);
      g.job=null;
      // Keep completed moves sealed on partial failure. Retry only missing seats.
      actions.forEach((r,i)=>{
        try{
          if(r.status!=='fulfilled')throw Error();
          move(g.state,booked.turns[i].seat,r.value);
        }catch{
          g.lastError='本轮有行动未完成。请检查模型配置或回复格式，重试未完成席位可能再次计费。';
        }
      });
      commit(g);
      return projection(g,key);
    });
  }
  async function handle(request){
    try{
      const key=request.headers.get('X-Arena-Key');
      if(request.method==='POST'){
        const op=await request.json().catch(()=>fail('请提交 JSON 操作。'));
        return reply(await post(op,key));
      }
      if(request.method!=='GET')fail('仅允许读取与提交。',405);
      const id=new URL(request.url).searchParams.get('id');
      if(id===null){
        return reply({games:db.prepare('SELECT summary FROM games ORDER BY created DESC').all().map(r=>JSON.parse(r.summary))});
      }
      const g=load(id);
      if(!g)fail('找不到这局游戏。',404);
      return reply(projection(g,key));
    }catch(e){
      return reply({error:e.status?e.message:'暂时无法读取对局，请稍后刷新。'},e.status||500);
    }
  }
  handle.close=()=>db.close();
  return handle;
}
