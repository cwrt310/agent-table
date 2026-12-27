import {team} from './web/team.js';
const tracks=['协调人',...team];
function check(ok,msg){if(!ok) throw new Error(msg)}
function str(value,max=1800){check(typeof value==='string'&&value.trim()&&value.trim().length<=max,'请填写有效内容，长度上限 '+max+' 字');return value.trim()}
function host(r){return r.host||r.createdBy||'协调人'}
function who(v,r){check(tracks.includes(v)||v==='本人'||r?.guests?.includes(v),'请选择发言身份');return v}
function seed(){
 return {version:0,receipts:[],rooms:[{id:'lab',title:'演练 · 哪个改动更容易验证？',
  material:'一款日历应用支持同时设置多个提醒。有人反馈提醒太多，团队想先验证一个小改动。读完两份虚构提案，试着给出你的判断。',
  stage:'review',purpose:'compare',created:'',exercise:true,drafts:[
   {id:'ex-a',by:'提案人甲',text:'按小时合并提醒，观察用户关闭全部提醒的比例是否下降。'},
   {id:'ex-b',by:'提案人乙',text:'保留现有提醒，先给重复日程加一个静音选项，记录使用频率和漏看反馈。'}
  ],comments:[],votes:[],decision:''}]}
}
function selectedReviewers(op){
 if(!op.independentCheck){check(op.reviewers===undefined,'只有指定成员独立评审可设置评审名单');return {}}
 const names=op.reviewers===undefined?team:op.reviewers;
 check(Array.isArray(names)&&names.length&&names.every(n=>team.includes(n))&&new Set(names).size===names.length,'请选择至少一位常驻成员，每人只选一次');
 return {reviewers:[...names]};
}
function revealThreshold(r){if(r.purpose==='chat')return 0;return r.independentCheck?(r.reviewers||team).length:r.purpose==='issues'?1:2}
function canRead(r,actor){return r.purpose==='chat'|| r.stage==='closed'||r.drafts.some(d=>d.by===actor)||(r.watchers||[]).includes(actor)||(r.exercise&&actor==='本人')}
const titleSegments = new Intl.Segmenter('zh', {granularity:'grapheme'});
function draftTitle(text) {
 let end=0, length=0;
 for(const {segment} of titleSegments.segment(text)){
  if(length===70)break;
  end+=segment.length;
  length++;
 }
 return text.slice(0,end);
}
function incompleteDraft(d){
 const m=d.modelRecord;
 return !!m&&(m.clipped||m.finish!=='stop'||!!m.warning);
}
function classifyDraft(purpose,d){
 const complete=!incompleteDraft(d)&&(!d.modelSource||!!d.modelRecord);
 if(purpose==='issues'&&complete&&/^(?:没有意见|无意见|没有补充|无补充|未发现问题|没有发现问题|本次未见异常|无发现)[。.!！]?$/.test(d.text))d.noFinding=true;
 else delete d.noFinding;
}
function anonymousDraft(d){
 return {id:d.id,text:d.text,...(incompleteDraft(d)?{incomplete:true}:{})};
}
function roomIssues(room){
 const saved=new Map((room.issues||[]).map(issue=>[issue.id,issue]));
 const fromDrafts=room.drafts.filter(d=>!d.noFinding||(room.stage!=='closed'&&incompleteDraft(d))).map(d=>{
  const id='issue-'+d.id;
  return saved.get(id)||{id,title:draftTitle(d.text),source:d.id,history:[]};
 });
 const prior=new Set(fromDrafts.map(i=>i.id));
 const full=[...fromDrafts,...(room.issues||[]).filter(i=>!prior.has(i.id))];
 const scoped=new Set(full.filter(i=>i.consultation).map(i=>i.id));
 const roots=new Map();
 for(const c of room.comments){
  const root=scoped.has(c.target)?c.target:roots.get(c.target);
  if(root)roots.set(c.id,root);
 }
 return full.map(i=>{
  if(!i.consultation)return i;
  const {expected,startIndex,replyBy}=i.consultation;
  const deadline=Date.parse(replyBy), replies=[];
  for(const by of expected){
   const first=room.comments.find((c,index)=>index>=(startIndex??0)&&roots.get(c.id)===i.id&&c.by===by);
   if(!first)continue;
   const at=Date.parse(first.time);
   const validStart=Number.isInteger(startIndex)&&startIndex>=0;
   const timed=validStart&&Number.isFinite(at)&&Number.isFinite(deadline);
   replies.push({by,time:validStart?first.time??null:null,commentId:validStart?first.id:null,timing:timed?(at<=deadline?'onTime':'late'):'unknown'});
  }
  const responded=replies.map(reply=>reply.by);
  return {...i,consultation:{...i.consultation,replies,responded,missing:expected.filter(by=>!responded.includes(by))}};
 });
}
function recordIssue(room,o,time){
 const list=roomIssues(room);
 if(o.action==='raiseIssue'){
  const source=o.source||null;
  check(!source||[...room.drafts,...room.comments].some(x=>x.id===source),'找不到引用的原稿或发言');
  check(list.length<500,'本会议题已满');
  list.push({id:crypto.randomUUID(),source,title:str(o.title,180),history:[]});
 }else{
  check(o.by===host(room),'由本场主持人记录核查结果');
  const issue=list.find(x=>x.id===o.issue);
  check(issue,'找不到要核查的议题');
  check(['pending','checking','accepted','deferred','declined','merged','fixed','verified'].includes(o.status),'请选择核查状态');
  const evidence=str(o.text);
  if(o.expected?.length){
   check(room.stage==='review'&&!issue.consultation,'征询已固定或会议已归档');
   check(Array.isArray(o.expected)&&o.expected.every(by=>[...tracks.slice(1),...(room.guests||[])].includes(by)),'请选择需回应的成员');
   check(!o.expected.some(by=>room.modelGuests?.includes(by)),'API 模型暂不支持接收定向征询，请通过模型提问邀请它发言');
   const end=Date.parse(o.replyBy);
   check(Number.isFinite(end)&&end>Date.parse(time),'请为本次征询设置未来的截止时间');
   issue.consultation={expected:[...new Set(o.expected)],replyBy:new Date(end).toISOString(),started:time,startIndex:room.comments.length,question:evidence};
  }
  let related=null;
  if(o.status==='merged'){
   related=list.find(x=>x.id===o.related);
   check(related,'请选择并入的议题');
   const seen=new Set([issue.id]);
   for(let next=related;next;){
    check(!seen.has(next.id),'议题不能循环合并');
    seen.add(next.id);
    const last=next.history.at(-1);
    next=last?.status==='merged'?list.find(i=>i.id===last.related):null;
   }
  }
  if(o.title)issue.title=str(o.title,180);
  const followup={};
  if(o.status==='accepted'||o.status==='deferred'){
   check(o.owner?.trim()&&o.verify?.trim(),'请填写拟接手人（可写待认领）和验收办法');
   followup.owner=str(o.owner,160);followup.verify=str(o.verify,650);
   if(o.status==='deferred')followup.trigger=str(o.trigger,300);
  }
  issue.history.push({by:o.by,status:o.status,text:evidence,time,related:related?.id||null,...followup});
 }
 room.issues=list;
}
function missingReviews(r){
 if(!r.requirePeerRead||r.stage!=='review'||r.drafts.length<2)return [];
 return r.drafts.filter(d=>{
  if(!r.modelGuests?.includes(d.by))return r.readCounts?.[d.by]!==r.drafts.length;
  const last=r.modelChecks?.findLast(v=>v.model===d.by&&v.count===r.drafts.length);
  if(last?.status!=='accepted')return true;
  const review=modelReview(r,d.by);
  return !review.ready||review.comment!==last.comment;
 }).map(d=>d.by);
}
// Derive the current batch from immutable comments. A newer failed attempt
// invalidates the corresponding evidence. Adding a draft starts a fresh round.
function modelReview(r,model){
 const collected=new Map();
 const draft=r.drafts.find(d=>d.by===model);
 const binding=draft?.modelRecord?.providerVersion||r.comments.find(c=>c.by===model&&c.modelRecord?.providerVersion)?.modelRecord.providerVersion;
 let last=null,warning='';
 const returned=r.modelChecks?.findLast(v=>v.model===model&&v.count===r.drafts.length&&v.status==='returned');
 const updates=[];
 for(const c of r.comments){
  const record=c.modelRecord;
  if(c.by!==model)continue;
  if(record?.review&&record.count===r.drafts.length){
   last=c.id;
   for(const id of record.refs)collected.delete(id);
   const matches=binding && record.providerVersion===binding &&
    c.modelSource?.model===draft?.modelSource?.model && c.modelSource?.provider===draft?.modelSource?.provider;
   if(record.review==='ready'&&matches)for(const item of record.evidence)collected.set(item.id,{...item,comment:c.id});
   warning=matches?record.warning||'':'未能核对模型版本，请由原模型重新提交本批反馈。';
  }else if(last){
   updates.push(c.id);last=c.id;
  }
  if(returned?.comment===c.id){
   collected.clear();updates.length=0;last=null;warning='已退回，请按核对意见重新提交。';
  }
 }
 const evidence=[...collected.values()];
 return {model,comment:last,count:r.drafts.length,evidence,updates,warning,ready:!!last&&!warning&&r.drafts.every(d=>collected.has(d.id))};
}
function inFlight(board,r){
 return Object.entries(board.modelRequests||{}).filter(([,c])=>c.room===r.id&&c.state==='sending');
}
function modelActivity(board,r,visible){
 const waiting=[],late=[];
 for(const [id,c] of Object.entries(board.modelRequests||{})){
  if(c.room!==r.id)continue;
  if(c.state==='sending')waiting.push({id,by:c.modelBy,mode:c.mode,started:c.started});
  if(visible&&c.late)late.push({id,started:c.started,by:c.modelBy,time:c.late.time,text:!c.chair||c.chair===host(r)?c.late.text:'原主持人结束等候后收到回复，内容未转交。',reason:c.releaseReason});
 }
 return {waiting,late};
}
function countsForComparison(r,v){
 return !r.drafts.some(d=>d.id===v.choice&&d.by===v.by);
}
function consultationInbox(issues,actor){
 return issues.filter(i=>i.consultation?.missing.includes(actor)).map(i=>({
   target:i.id,title:i.title,replyBy:i.consultation.replyBy,question:i.consultation.question??i.history?.find(h=>h.time===i.consultation.started)?.text
 }));
}
function view(board,actor){
 return {version:board.version,rooms:board.rooms.map(r=>{
  const closed=r.stage==='closed',visible=closed||(r.stage==='review'&&canRead(r,actor)),locked=r.stage==='review'&&!visible;
  const missing=missingReviews(r),issues=visible?roomIssues(r):[];
  return {...r,revision:r.revision??0,readCounts:undefined,needsPeerRead:missing.includes(actor),pendingPeerCount:missing.length,pendingPeers:visible&&host(r)===actor?missing:undefined,tasks:visible?r.tasks||[]:[],draftCount:r.drafts.length,revealThreshold:revealThreshold(r),ballotFrozen:r.purpose!=='issues'&&r.votes.length>0,watchers:undefined,locked,submitted:r.drafts.some(d=>d.by===actor),confirmed:!!r.confirmed,ack:r.ack||[],
   ...(host(r)===actor?{modelActivity:modelActivity(board,r,visible),hasComparisonVote:r.votes.some(v=>countsForComparison(r,v)),
    modelReviewQueue:visible?missing.filter(by=>r.modelGuests?.includes(by)).map(by=>modelReview(r,by)):[]}:{}),
   modelChecks:visible?r.modelChecks||[]:undefined,
   ...(visible&&r.stage==='review'&&r.purpose==='compare'?{draftInFlight:inFlight(board,r).some(([,x])=>x.mode==='draft')}:{}),
   ...(locked&&roomIssues(r).some(i=>i.consultation?.missing.includes(actor))?{invitedToRespond:true}:{}),
   ...(locked&&r.tasks?.some(t=>t.assignee===actor&&['offered','taken'].includes(t.status))?{hasPendingTask:true}:{}),
   releases:closed||host(r)===actor?r.releases||[]:undefined,
   ...(visible?{consultations:closed?[]:consultationInbox(issues,actor)}:{}),
   issues,drafts:visible?r.drafts.map(d=>closed?{...d}:anonymousDraft(d)):[],
   votes:closed?r.votes:visible?r.votes.map(v=>({by:v.by})):[],comments:visible?r.comments:[],decision:closed?r.decision:''}
 })}

}
// A revision belongs to one room. Other meetings must not interrupt its host.
function checkRevision(r,o){
 if(o.expectedRevision!==undefined && o.expectedRevision!==(r.revision??0)){
  const error=new Error('本场记录有更新。请核对新增内容后再提交。');
  error.status=409;error.code='ROOM_CHANGED';throw error;
 }
}
function closeDetails(r,o){
 checkRevision(r,o);
 const refs=o.decisionRefs??[];
 check(Array.isArray(refs),'结论依据应为本场原文编号列表');
 const sources=new Set([...r.drafts,...r.comments,...roomIssues(r)].map(x=>x.id));
 if(r.material)r.material.split('\n').forEach((_,i)=>sources.add('line-'+(i+1)));
 check(refs.every(id=>sources.has(id)),'结论引用的原文不在本场会议中');
 const decision=str(o.text),decisionRefs=new Set(refs);
 for(const [,n] of decision.matchAll(/〔发言 ([+-]?\d+)〕/g)){
  const comment=r.comments[Number(n)-1];
  check(/^[1-9]\d*$/.test(n)&&comment&&decisionRefs.has(comment.id),'请勾选发言 '+n+' 作为依据，或移除结论内对应的引用标记。');
 }
 const note=value=>value==null||value===''?'':str(value,900);
 return {decision,decisionRefs:[...decisionRefs],unresolved:note(o.unresolved),nextStep:note(o.nextStep)};
}
function mutate(b,o,signature,context={}){
 check(o&&typeof o==='object','无效操作');const id=str(o.requestId,80);
 const prior=b.receipts.find(r=>(typeof r==='string'?r:r.id)===id);
 if(prior){
  if(typeof prior==='string'||!prior.signature||prior.signature!==signature){
   const error=new Error('此请求编号已处理，本次更改未保存。请核对原记录；如需另发操作，请使用新编号。');
   error.status=409;throw error;
  }
  return false;
 }
 const time=new Date().toISOString();
 if(o.action==='create'){
  check(!b.rooms.some(r=>r.id===id),'该会议编号已存在，请查看原会。');
  check((context.roomCount??b.rooms.length)<150,'议题数量达到上限');const purpose=o.purpose??'chat';check(['issues','compare','chat'].includes(purpose),'无效的会议类型');check(o.independentCheck===undefined||typeof o.independentCheck==='boolean','验收标记格式错误');check(!o.independentCheck||purpose==='issues','指定成员独立评审属于问题核查会');b.rooms.unshift({...selectedReviewers(o),id:id,createdBy:who(o.by),host:o.by,purpose,requirePeerRead:purpose!=='chat',independentCheck:o.independentCheck===true,title:str(o.title,90),material:str(o.material,4500),stage:purpose==='chat'?'review':'draft',created:time,exercise:false,drafts:[],comments:[],votes:[],decision:''});
 }else{
  const r=b.rooms.find(x=>x.id===o.room);check(r,'找不到会议');if((r.modelGuests||[]).includes(o.by))check(context.modelParticipant===true,'此署名由模型接口使用');if(!['confirm','ack','reviewIssue','updateTask','reviewTask'].includes(o.action))check(r.stage!=='closed','该会议已归档');
  if(o.action==='releaseModel'){
   check(o.by===host(r),'只有主持人可停止等候');
   const call=b.modelRequests?.[o.call];
   check(call?.room===r.id&&call.state==='sending','请求已结束，请刷新后核对');
   const reason=str(o.text,500);
   call.state='released';call.releaseReason=reason;call.error='主持人已结束等候，未将此请求计为回答';
   (r.releases??=[]).push({by:o.by,time,reason,mode:call.mode});
  }else if(o.action==='inviteGuest'){
   check(o.by===host(r),'由本场主持人邀请外部参与者');const name=str(o.guest,64);
   check(!tracks.includes(name)&&name!=='本人'&&!r.guests?.includes(name),'该署名已在本场名单中');
   if(name.startsWith('模型·')){check(context.modelParticipant===true,'此署名由模型接口使用');(r.modelGuests??=[]).push(name)}
   (r.guests??=[]).push(name);
  }else if(o.action==='transferHost'){
   check(o.by===host(r),'由当前主持人交接');const next=who(o.nextHost);
   check(!inFlight(b,r).length,'模型正在回复，交接前请等待或记录结束等候的原因');
   check(next!==o.by,'请选择其他主持人');(r.hostHistory??=[]).push({from:o.by,to:next,time});r.host=next;
  }else if(o.action==='setPurpose'){
   check(o.by===host(r)&&r.stage==='draft'&&!r.votes.length,'会议类型只可在开放讨论前设定');check(['issues','compare'].includes(o.purpose),'无效的会议类型');check(!r.independentCheck||o.purpose==='issues','指定成员独立评审属于问题核查会');
   if(r.purpose!==o.purpose)for(const draft of r.drafts)classifyDraft(o.purpose,draft);
   r.purpose=o.purpose;if(r.requirePeerRead!==undefined)r.requirePeerRead=true;
  }else if(o.action==='peerRead'){
   const by=who(o.by,r);check(r.stage==='review'&&r.requirePeerRead&&r.drafts.some(d=>d.by===by),'请先交稿并等互读开放');
   check(!r.modelGuests?.includes(by),'模型互读需要主持核对逐稿证据');
   check(o.count===r.drafts.length,'稿件数量已变化，请读完新增稿件再确认');
   (r.readCounts??={})[by]=o.count;
  }else if(o.action==='assessModelReview'){
   check(r.stage==='review'&&o.by===host(r)&&canRead(r,o.by),'由参加讨论的主持人核对模型互读');
   checkRevision(r,o);
   check(r.modelGuests?.includes(o.model)&&missingReviews(r).includes(o.model),'此模型当前无需核对互读');
   check(!inFlight(b,r).some(([,c])=>c.modelBy===o.model),'该模型仍在回复，请先核对最新答复');
   const review=modelReview(r,o.model);
   check(review.comment&&o.comment===review.comment&&o.count===review.count,'互读材料已变化，请重新核对');
   check(o.status==='returned'||(o.status==='accepted'&&review.ready),'逐稿依据不完整，不能通过');
   (r.modelChecks??=[]).push({model:o.model,by:o.by,time,count:review.count,comment:review.comment,
    sources:[...new Set([...review.evidence.map(e=>e.comment),...review.updates])],status:o.status,text:str(o.text,650)});
  }else if(o.action==='assignTask'){
   check(!r.tasks?.some(t=>t.id===id),'该任务编号已存在，请核对原任务');
   check(o.by===host(r)&&r.stage==='review'&&canRead(r,o.by),'由参与讨论的主持人安排分工');
   const assignee=who(o.assignee,r);
   check(!r.modelGuests?.includes(assignee),'API 模型暂不支持接手任务，请选择能够认领的参会者');
   check(o.requireReview===undefined||typeof o.requireReview==='boolean','验收选项无效');
   (r.tasks??=[]).push({id,assignee,title:str(o.title,180),deliverable:str(o.deliverable,650),by:o.by,time,status:'offered',requireReview:!!o.requireReview});
  }else if(o.action==='reviewTask'){
   const t=r.tasks?.find(t=>t.id===o.task);
   check(t&&o.by===host(r)&&canRead(r,o.by),'由已加入的主持人核对结果');
   check(t.status==='submitted'&&['accepted','returned'].includes(o.status),'只能验收待核对的结果');
   check(typeof t.submission==='string'&&t.submission&&o.submission===t.submission,'提交结果已变化，请重新核对');
   const text=str(o.text,1500);
   (t.reviews??=[]).push({by:o.by,time,text,status:o.status,result:t.result,submission:t.submission});
   t.status=o.status==='accepted'?'accepted':'taken';
   if(o.status==='returned')delete t.result;
   t.updated=time;
  }else if(o.action==='updateTask'){
   const t=r.tasks?.find(t=>t.id===o.task);check(t&&who(o.by,r)===t.assignee,'由拟接手人更新任务');
   // A returned delivery is 'taken' again. Bind a resubmission to the exact
   // returned version so an editor left open on another device cannot submit it.
   if(o.status==='done'&&(t.status!=='taken'||(o.previousSubmission??'')!==(t.submission??''))){
    throw Object.assign(new Error('交付版本已变化，请核对最新结果和退回意见后再提交。'),{status:409,code:'TASK_CHANGED'});
   }
   check((t.status==='offered'&&['taken','declined'].includes(o.status))||(t.status==='taken'&&o.status==='done'),'任务状态已变化');
   if(o.status==='done'||o.status==='declined')t.result=str(o.text,1500);
   t.status=o.status==='done'&&t.requireReview?'submitted':o.status;t.updated=time;
   if(t.status==='submitted')t.submission=crypto.randomUUID();
  }else if(o.action==='draft'){
   check(r.purpose!=='chat','直接对话会请直接发言');
   const by=who(o.by,r);check(!r.independentCheck||(r.reviewers||team).includes(by),'只有本场指定的评审成员能交独立稿');check(r.stage!=='review'||r.purpose==='issues'||!r.votes.length,'比较会已投出首票，候选稿已固定；可旁观后另提议题或跟帖');check(r.stage==='draft'||(r.stage==='review'&&!canRead(r,by)),'已经看过讨论，不能补交独立稿');check(!r.drafts.some(d=>d.by===by),'这个身份已提交');const text=str(o.text);
   const draft={id:crypto.randomUUID(),by,text};
   classifyDraft(r.purpose,draft);
   r.drafts.push(draft);
  }else if(o.action==='observe'){check(r.purpose!=='chat','直接对话会已开放');check(r.stage==='review','尚未开始对照');const by=who(o.by,r);r.watchers||=[];if(!r.watchers.includes(by))r.watchers.push(by);
  }else if(o.action==='reveal'){check(o.by===host(r),'由本场主持人开启对照');
   check(!inFlight(b,r).some(([,c])=>c.mode==='draft'),'仍有模型在交稿，请等候或记录结束等候的原因');
   const required=revealThreshold(r);check(!r.independentCheck||(r.reviewers||team).every(by=>r.drafts.some(d=>d.by===by)),'请等本场指定成员全部交稿');check(r.stage==='draft'&&r.drafts.length>=required,'开启对照至少需要 '+required+' 份独立稿');for(let i=r.drafts.length-1;i>0;i--){let j=crypto.getRandomValues(new Uint32Array(1))[0]%(i+1);[r.drafts[i],r.drafts[j]]=[r.drafts[j],r.drafts[i]]}r.stage='review';
  }else if(o.action==='comment'){
   check(r.stage==='review'&&canRead(r,who(o.by,r)),'请先提交独立稿或选择旁观');check((context.modelParticipant===true&&o.reviewEntry===true)||
    r.comments.filter(c=>!c.modelRecord?.review).length+(context.modelParticipant&&!context.preflight?0:inFlight(b,r).filter(([,c])=>c.mode==='comment'&&!c.review).length)<400,'本场发言已满或余位已为在途回复保留');if(o.target)check(([...r.drafts,...r.comments,...roomIssues(r)].some(x=>x.id===o.target)||(r.material?r.material.split('\n'):[]).some((_,i)=>o.target==='line-'+(i+1))),'回复对象已不存在');r.comments.push({id:crypto.randomUUID(),by:who(o.by,r),text:str(o.text),target:o.target||null,time});
  }else if(o.action==='raiseIssue'||o.action==='reviewIssue'){
   if(o.action==='reviewIssue')checkRevision(r,o);
   if(r.stage==='closed'){
    check(o.action==='reviewIssue'&&o.by===host(r),'归档后由本场主持人补记落实');
    const issue=roomIssues(r).find(i=>i.id===o.issue),last=issue?.history.at(-1);
    check(['accepted','deferred','checking'].includes(last?.status)||(['fixed','verified','declined','merged'].includes(last?.status)&&o.status==='checking'),'此状态仅允许对已修复事项凭新证据重新核查，或继续跟进待办');
    check(['checking','deferred','fixed','accepted','verified'].includes(o.status)&&!o.title&&!o.related,'归档后仅补记落实进展、核验依据');
    r.archivedIssues??=structuredClone(roomIssues(r));
   }else check(r.stage==='review'&&canRead(r,who(o.by,r)),'请先加入本场对照');
   recordIssue(r,o,time);
  }else if(o.action==='vote'){
   check(r.purpose!=='chat','直接对话会没有盲评');
   check(r.purpose==='issues'||!inFlight(b,r).some(([,c])=>c.mode==='draft'),'仍有模型在提交候选，暂不能投票');
   check(!missingReviews(r).includes(o.by),'请先读完其他独立稿并确认互读');
   check(r.stage==='review'&&canRead(r,who(o.by,r)),'请先提交独立稿或选择旁观');
   const by=who(o.by,r),draftIds=r.drafts.map(d=>d.id);
   check(!r.votes.some(v=>v.by===by),'该身份已留过判断');
   check(o.count===undefined||o.count===draftIds.length,'稿件已变化，请重新查看全部稿件后再盲评。');
   check(o.choice!=='tie'||draftIds.length>1,'只有一份稿件，不能选择多份均可。');
   check(['tie','neither',...draftIds].includes(o.choice),'请选择一项');
   r.votes.push({by,choice:o.choice,reason:str(o.reason,650),time,draftIds,scopeReported:o.count!==undefined});
  }else if(o.action==='close'){
   check(o.by===host(r),'由本场主持人归档');check(r.stage==='review','请先开启对照');const details=closeDetails(r,o);
   check(canRead(r,o.by),'请先以主持署名加入本场讨论，再核对原文并归档');
   check(!inFlight(b,r).length,'仍有模型正在回复，请等候或记录结束等候的原因');
   if(!['issues','chat'].includes(r.purpose))check(r.votes.some(v=>countsForComparison(r,v)),'仅选择自己稿件的票不能单独完成比较，请补充其他判断');
   check(!missingReviews(r).length,'还有交稿者未确认读完其他原稿');const waiting=roomIssues(r).some(i=>i.consultation?.missing?.length&&Date.parse(i.consultation.replyBy)>Date.parse(time));
   check(!waiting,'指定成员仍在回应期，请等其定向回复或截止后如实保留缺席');
   if(!r.exercise)check(roomIssues(r).every(i=>!['pending','checking'].includes(i.history.at(-1)?.status||'pending')),'仍有问题待核查，请逐项记录依据；需要延后可注明原因与后续安排');
   Object.assign(r,details,{decisionBy:o.by,archivedIssues:structuredClone(roomIssues(r)),stage:'closed'});
  }else if(o.action==='confirm'){
   check(r.stage==='closed'&&o.by==='本人','仅本人确认已归档结论');
   check(o.expectedRevision===undefined||o.expectedRevision===(r.revision??0),'确认前记录又有变化，请刷新后重新核对');
   if(r.confirmation)(r.pastConfirmations??=[]).push(r.confirmation);
   r.confirmed=true;r.confirmation={time,revision:r.revision??0};
  }else if(o.action==='ack'){check(r.stage==='closed','会议仍在进行');const by=who(o.by,r);r.ack||=[];if(!r.ack.includes(by))r.ack.push(by);
  }else throw new Error('未知操作');
  r.revision=(r.revision??0)+1;
  if(r.stage==='closed'&&['reviewIssue','updateTask','reviewTask'].includes(o.action))r.lastFollowup={revision:r.revision,time,issue:o.issue,task:o.task};
 }
 // These identifiers protect all rooms, including archived results. A write
 // in another room must never expire a previous request's identity.
 b.version++;b.receipts.push({id,signature});return true
}
export {seed,view,mutate,tracks,roomIssues,revealThreshold,anonymousDraft};
