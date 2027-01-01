import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
const [actor,file,roomId,after]=process.argv.slice(2);if(!actor){console.error('用法：node agent.mjs 成员甲 [--inbox | 操作.json | --room 会议ID | --wait 会议ID [最后已读发言ID或接续标记]]');process.exit(2)}
const endpoint=new URL('http://127.0.0.1:'+(process.env.AGENT_TABLE_PORT||4781)+'/api/board');endpoint.searchParams.set('actor',actor);
function diagnoseNetwork(error,url,isWrite){
 const code=error?.cause?.code||error?.code;
 const loopback=/^(localhost|127\.[\d.]+|\[::1\])$/.test(url.hostname);
 const retryHint=isWrite?'收稿状态待确认，请先读取本场，再决定是否用原 requestId 重试。':'';
 if(code==='ETIMEDOUT'&&loopback){
  return Error('连接本机会议室超时（ETIMEDOUT，目标 '+url.origin+'）。若当前在网络隔离沙箱中运行，请放行本命令在沙箱外执行，或核对本机回环策略。'+retryHint);
 }
 if(code==='ECONNREFUSED'){
  return Error('无法连接本机会议室（ECONNREFUSED，目标 '+url.origin+'）。请确认已运行 npm start 启动本机服务，或核对 AGENT_TABLE_PORT。'+retryHint);
 }
 if(error?.name==='TimeoutError'||error?.name==='AbortError'){
  return Error('等待本机会议室响应超时（目标 '+url.origin+'）。'+retryHint);
 }
 return Error('访问本机会议室失败（'+(code||error?.message||'未知网络错误')+'，目标 '+url.origin+'）。'+retryHint);
}
async function request(url,options={},{timeoutMs=8000,isWrite=false}={}){
 try{return await fetch(url,{...options,signal:AbortSignal.timeout(timeoutMs)})}
 catch(error){throw diagnoseNetwork(error,url,isWrite)}
}
async function readJson(response,url,isWrite=false){
 try{return await response.json()}
 catch(error){throw diagnoseNetwork(error,url,isWrite)}
}
try{
if(file==='--wait'||file==='--room'){
 if(!roomId)throw Error('请指定要读取的会议 ID');
 endpoint.searchParams.set('room',roomId);
}
if(file==='--wait'){
 const deadline=Date.now()+45000;
 const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,20);
 const scope=digest([roomId,actor]);
 const marker=/^v1:([a-f0-9]{20}):([a-f0-9]{20}):(.*)$/.exec(after||'');
 if(marker&&marker[1]!==scope)throw Error('接续标记与会议或署名不符，请先读取本场。');
 const cursor=marker?marker[3]:after;
 let previous=marker?.[2],room,etag;
 for(;;){
  const response=await request(endpoint,{headers:etag?{'If-None-Match':etag}:{}});
  if(response.status!==304){
   if(!response.ok)throw Error('读取参与视图失败：'+response.status);
   room=(await readJson(response,endpoint)).rooms.find(r=>r.id===roomId);
   etag=response.headers.get('ETag');
  }
  if(!room)throw Error('找不到指定会议');
  const position=cursor?room.comments.findIndex(c=>c.id===cursor):-1;
  if(cursor&&position<0)throw Error('该会议当前视图中没有这个发言 ID');
  const comments=room.comments.slice(position+1).filter(c=>c.by!==actor);
  const host=room.host||room.createdBy||'协调人',chair=host===actor;
  const tasks=(room.tasks||[]).filter(t=>t.assignee===actor||(chair&&t.status==='submitted'));
  const pendingIssues=chair?(room.issues||[]).map(i=>({id:i.id,status:i.history?.at(-1)?.status||'pending'}))
   .filter(i=>['pending','checking'].includes(i.status)):[];
  const assignments=chair?(room.tasks||[]).map(({id,assignee,status,updated})=>({id,assignee,status,updated})):[];
  const needsDraft=room.stage==='draft'&&!room.submitted&&(!room.independentCheck||room.reviewers?.includes(actor));
  const summary={room:roomId,actor,host,stage:room.stage,locked:room.locked,submitted:room.submitted,
   needsDraft,needsPeerRead:room.needsPeerRead,ballotFrozen:room.ballotFrozen,
   invitedToRespond:!!room.invitedToRespond,hasPendingTask:!!room.hasPendingTask,
   modelReviewQueue:room.modelReviewQueue,modelActivity:room.modelActivity,consultations:room.consultations||[],tasks,
   ...(chair?{pendingIssues,assignments,hasComparisonVote:room.hasComparisonVote,pendingPeers:room.pendingPeers,
    draftCount:room.draftCount,revealThreshold:room.revealThreshold}:{})};
  // Only events relevant to this participant should wake a continuing listener.
  const checkUpdate=actor==='本人'&&room.confirmed&&room.lastFollowup&&(!room.confirmation||room.lastFollowup.revision>room.confirmation.revision);
  if(chair||checkUpdate)summary.lastFollowup=room.lastFollowup;
  const state=digest([summary,room.needsPeerRead?room.draftCount:null]);
  const initial=pendingIssues.length||room.invitedToRespond||room.hasPendingTask||room.modelActivity?.waiting.length||room.modelReviewQueue?.length||room.consultations?.length||
   tasks.some(t=>['offered','taken'].includes(t.status)||(chair&&t.status==='submitted'))||
   room.needsPeerRead||room.stage==='closed'||room.locked||needsDraft||
   (chair&&room.stage==='draft'&&room.draftCount>=room.revealThreshold);
  const ready=comments.length>0||(previous!==undefined?previous!==state:initial);
  const remaining=deadline-Date.now();
  if(ready||remaining<=0){
   const last=room.comments.at(-1)?.id??null;
   const resumeCursor='v1:'+scope+':'+state+':'+(last??'');
   console.log(JSON.stringify({...summary,revision:room.revision,timedOut:!ready,comments,cursor:last,resumeCursor,
    ...(room.needsPeerRead?{drafts:room.drafts}:{}),
    ...(room.stage==='closed'?{decision:room.decision,decisionRefs:room.decisionRefs,unresolved:room.unresolved,nextStep:room.nextStep}:{})},null,2));
   break;
  }
  previous=state;
  await delay(Math.min(1500,remaining));
 }
}else if(file==='--inbox'){
 endpoint.searchParams.set('scope','inbox');
 const res=await request(endpoint);
 const data=await readJson(res,endpoint);
 if(!res.ok||!Array.isArray(data.inbox))throw Error('未收到待办清单，请核对本机服务版本。');
 console.log(JSON.stringify(data,null,2));
}else if(file==='--room'){
 const res=await request(endpoint);
 const data=await readJson(res,endpoint);
 console.log(JSON.stringify(data.rooms?.[0]??data,null,2));
 if(!res.ok)process.exitCode=1;
}else{
let options={};if(file){
 const op=JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/,''));
 if(!op.requestId)throw Error('请在操作文件中保留一个唯一 requestId，重试请复用。');
 endpoint.searchParams.set('scope','room');
 options={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...op,by:actor})};
}
const r=await request(endpoint,options,{timeoutMs:file?15000:8000,isWrite:!!file});console.log(JSON.stringify(await readJson(r,endpoint,!!file),null,2));if(!r.ok)process.exitCode=1;
}
}catch(error){console.error(error.message);process.exitCode=1}
