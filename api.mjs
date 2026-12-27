import {seed,view,mutate,roomIssues,revealThreshold,anonymousDraft} from './model.mjs';
import {lookupRooms} from './catalog.mjs';
const key='agent-table-v1.json';
const json=(x,status=200)=>Response.json(x,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
async function read(env){const file=await env.BUCKET.get(key);return [file?await file.json():seed(),file?.etag]}
// A validator refers to a particular projection, never to another actor or room.
// On SQLite the idle path reads only the storage tag, not the serialized archive.
async function readView(request,env,url){
 const token=request.headers.get('If-None-Match');
 const makeTag=tag=>tag&&!url.searchParams.has('q')?`W/"agent-table1-${encodeURIComponent(tag)}-${encodeURIComponent(url.pathname+url.search)}"`:null;
 const unchanged=etag=>new Response(null,{status:304,headers:{ETag:etag,'Cache-Control':'no-store'}});
 const includeLatest=url.searchParams.get('scope')==='room';
 const room=url.pathname==='/api/reader'?url.searchParams.get('id')||null
   :url.searchParams.has('room')?url.searchParams.get('room'):includeLatest?null:undefined;
 const spec={room,includeLatest};
 if(token&&env.STORE&&token===makeTag(env.STORE.head(spec)))return {response:unchanged(token)};
 if(token&&typeof env.BUCKET?.head==='function'){
  const stored=await env.BUCKET.head(key);
  if(token===makeTag(stored?.etag))return {response:unchanged(token)};
 }
 const scope=url.searchParams.get('scope');
 const indexed=room===undefined&&(scope==='catalog'||scope==='inbox')&&env.STORE?.directory;
 const snapshot=indexed?env.STORE.directory(({version,tag,rows,load})=>{
  const actor=url.searchParams.get('actor')||'本人';
  const query=(url.searchParams.get('q')||'').trim().toLowerCase();
  const data=lookupRooms(env.STORE,{version,rows,load:id=>library(load(id),actor,false).rooms[0]},actor,scope==='inbox',query);
  if(scope==='catalog'){
   data.catalogKey=tag+'-'+actor;
   if(query&&url.searchParams.get('base')===data.catalogKey)delete data.rooms;
  }
  return data;
 }):env.STORE?env.STORE.read(spec):await read(env).then(([board,tag])=>({board,tag}));
 const {board,tag,data}=snapshot;
 const etag=makeTag(tag);
 if(token&&token===etag)return {response:unchanged(etag)};
 return {board,data,send(data){const res=json(data);if(etag)res.headers.set('ETag',etag);return res}};
}
function latestInfo(board){
 if(Object.hasOwn(board,'latestRoomInfo'))return board.latestRoomInfo;
 const room=board.rooms.find(r=>!r.exercise);
 return room?{id:room.id,title:room.title}:null;
}
function singleView(board,actor,room){
 return {...view({...board,rooms:[room]},actor),latest:latestInfo(board)};
}
// Derive both inboxes from the participant projection. A locked task never
// carries the task title, its author or its delivery requirements here.
function actionLabels(r,actor){
 const actions=[];
 if(r.stage==='draft'&&r.independentCheck&&!r.submitted&&r.reviewers?.includes(actor))actions.push('提交独立稿');
 if(r.needsPeerRead)actions.push('读其他稿件');
 if(r.invitedToRespond||r.consultations?.length)actions.push('回应征询');
 if(r.modelReviewQueue?.length)actions.push('核对模型互读');
 if(r.hasPendingTask||r.tasks?.some(t=>t.assignee===actor&&['offered','taken'].includes(t.status)))actions.push('认领或回报任务');
 if(actor===(r.host||r.createdBy||'协调人')){
  if(r.locked)actions.push('以主持身份加入讨论');
  if(r.stage==='draft'&&r.draftCount>=r.revealThreshold&&!r.modelActivity?.waiting.length)actions.push('核对收稿并开放对照');
  if(r.tasks?.some(t=>t.status==='submitted'))actions.push('验收任务');
  if(r.issues?.some(i=>['pending','checking'].includes(i.history?.at(-1)?.status||'pending')))actions.push('核查议题');
  if(r.modelActivity?.waiting.length)actions.push('查看模型进度');
 }
 if(actor==='本人'&&r.confirmed&&r.lastFollowup&&(!r.confirmation||r.lastFollowup.revision>r.confirmation.revision))actions.push('核对确认后的更新');
 return actions;
}
function library(board,actor,inbox){
 const {rooms,version}=view(board,actor);
 for(const r of rooms)r.actions=r.exercise?[]:actionLabels(r,actor);
 if(!inbox)return {version,rooms};
 const entries=rooms.filter(r=>r.actions.length).map(({id,title,stage,actions})=>({id,title,stage,actions}));
 return {version,actor,inbox:entries};
}
async function fetchRoom(request,env){
 const u=new URL(request.url);
 if(u.pathname==='/api/reader'){
  if(request.method!=='GET')return json({error:'阅读页只支持 GET'},405);
  const {response,board,send}=await readView(request,env,u);
  if(response)return response;
  const requestedId=u.searchParams.get('id');
  const room=requestedId?board.rooms.find(r=>r.id===requestedId):board.rooms.find(r=>!r.exercise)||board.rooms[0];
  if(!room)return json({error:'未找到这场会议'},404);
  // The owner reads without submitting, voting, or changing a participant's state.
  const closed=room.stage==='closed';
  const shared=closed||room.stage==='review';
  return send({...(u.searchParams.get('scope')==='room'?{latest:latestInfo(board)}:{}),room:{
   id:room.id,host:room.host||room.createdBy||'协调人',createdBy:room.createdBy,decisionBy:room.decisionBy,purpose:room.purpose||'compare',title:room.title,material:room.material,stage:room.stage,created:room.created,
   exercise:!!room.exercise,draftCount:room.drafts.length,independentCheck:!!room.independentCheck,revealThreshold:revealThreshold(room),
   drafts:shared?room.drafts.map(d=>closed?{id:d.id,text:d.text,by:d.by,modelSource:d.modelSource,modelRecord:d.modelRecord}:anonymousDraft(d)):[],
   tasks:shared?room.tasks||[]:[],modelChecks:shared?room.modelChecks||[]:[],issues:shared?roomIssues(room):[],comments:shared?room.comments:[],votes:closed?room.votes:[],decision:closed?room.decision:'',
   ...(closed?{decisionRefs:room.decisionRefs||[],unresolved:room.unresolved||'',nextStep:room.nextStep||'',
     confirmation:room.confirmation,lastFollowup:room.lastFollowup,releases:room.releases||[]}:{}),
   archivedIssues:closed?(room.archivedIssues||roomIssues(room)):[],confirmed:closed&&!!room.confirmed,ack:closed?(room.ack||[]):[]
  }});
 }
 const longQuery=u.pathname==='/api/search';
 if(longQuery){
  if(request.method!=='POST')return json({error:'请提交查询词'},405);
  if(request.headers.get('origin')&&request.headers.get('origin')!==u.origin)return json({error:'请求来源不符'},403);
  if(request.headers.get('content-type')?.split(';')[0].trim()!=='application/json')return json({error:'需要 JSON'},415);
  let body;try{body=await request.json()}catch{return json({error:'查询格式错误'},400)}
  if(typeof body?.q!=='string'||body.q.length>12000)return json({error:'查询词最多 12000 字，请选择较短的原句'},400);
  u.searchParams.set('scope','catalog');
  u.searchParams.set('q',body.q);
 }else if(u.pathname!=='/api/board')return new Response('Not found',{status:404});
 const scoped=u.searchParams.get('scope')==='room';
 if(request.method==='GET'||longQuery){
  const {response,board,send,data}=await readView(request,env,u);
  if(response)return response;
  if(data){
   if(u.searchParams.get('since')===String(data.version))return json({version:data.version,unchanged:true});
   return send(data);
  }
  const actor=u.searchParams.get('actor')||'本人';
  const id=u.searchParams.get('room');
  const chosen=id!==null?board.rooms.find(r=>r.id===id):scoped?(board.rooms.find(r=>!r.exercise)||board.rooms[0]):null;
  if((id!==null||scoped)&&!chosen)return json({error:'未找到这场会议'},404);
  if(u.searchParams.get('since')===String(board.version))return json({version:board.version,unchanged:true});
  if(scoped)return send(singleView(board,actor,chosen));
  const scope=u.searchParams.get('scope');
  if(scope==='catalog'){
   const {rooms,version}=library(chosen?{...board,rooms:[chosen]}:board,actor,false);
   const byId=new Map(rooms.map(r=>[r.id,r]));
   const query=(u.searchParams.get('q')||'').trim().toLowerCase();
   return send(lookupRooms(null,{version,rows:rooms,load:id=>byId.get(id)},actor,false,query));
  }
  if(scope==='library'||scope==='inbox')return send(library(chosen?{...board,rooms:[chosen]}:board,actor,scope==='inbox'));
  return send(view(chosen?{...board,rooms:[chosen]}:board,actor));
 }
 if(request.method!=='POST')return json({error:'仅支持 GET 和 POST'},405);
 if(request.headers.get('origin')&&request.headers.get('origin')!==u.origin)return json({error:'请求来源不符'},403);
 if(!request.headers.get('content-type')?.includes('application/json'))return json({error:'需要 JSON'},415);
 const body=await request.text();if(body.length>12000)return json({error:'内容过长'},413);
 let op;try{op=JSON.parse(body)}catch{return json({error:'JSON 格式错误'},400)}
 if(!op||typeof op!=='object')return json({error:'操作格式错误'},400);
 const actor=u.searchParams.get('actor');if(actor&&actor!==op.by)return json({error:'请求署名与操作署名不一致'},400);
 const target=op.action==='create'&&typeof op.requestId==='string'?op.requestId.trim():op.room;
 if(u.searchParams.has('room')&&u.searchParams.get('room')!==target)return json({error:'请求与操作的会议编号不一致'},400);
 const reply=b=>{
  if(!scoped)return json(view(b,op.by||'本人'));
  const room=b.rooms.find(r=>r.id===target);
  return room?json(singleView(b,op.by,room)):json({error:'未找到这场会议'},404);
 };
 const canonical=JSON.stringify(Object.fromEntries(Object.entries(op).sort(([a],[b])=>a<b?-1:a>b?1:0)));
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical));
 const signature=Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
 if(env.STORE){
  try{
   const requestId=typeof op.requestId==='string'?op.requestId.trim():'';
   await env.STORE.write({room:target,requestId},(board,context)=>{
    try{mutate(board,op,signature,context)}catch(e){e.status??=400;throw e}
   });
   return reply(env.STORE.read(scoped?{room:target}:{}).board);
  }catch(e){
   return e.status?json({error:e.message,code:e.code},e.status):json({error:'存储暂不可用，请核对回执后用原编号重试'},503);
  }
 }
 for(let i=0;i<6;i++){
  const [b,tag]=await read(env);try{if(!mutate(b,op,signature))return reply(b)}catch(e){return json({error:e.message,code:e.code},e.status||400)}
  const result=await env.BUCKET.put(key,JSON.stringify(b),{onlyIf:tag?{etagMatches:tag}:{etagDoesNotMatch:'*'}});if(result)return reply(b);
 }
 return json({error:'同时更新较多，请稍后重试'},409)
}
export {fetchRoom};
