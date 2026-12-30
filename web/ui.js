import {team} from './team.js';

(function ui(){
const $=s=>document.querySelector(s), app=$('#app'), modal=$('#modal');
const actors=['协调人',...team,'本人'],cols=['#4d7c99','#4c9973','#cd8242','#9a79a6','#c29b47','#917363','#b96b69','#478a87'];
const names={draft:'独立提交',review:'匿名对照',closed:'会议归档'}, tabs={desk:'会议桌',issues:'逐项跟进',discussion:'讨论串',tasks:'分工',material:'原始材料',record:'会议记录'};
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let board,readerRoom,latestReader,tab='desk',by='本人',mode='read',roomId='',pending,refreshTimer,pointer=0;
function loadActor(){try{by=localStorage.getItem('agent-table-actor')||by}catch{}}
let activeHash='',readerTarget='',startMeeting=false;
let collaboration;
function room(){
 if(!board)return undefined;
 if(roomId)return board.rooms.find(r=>r.id===roomId);
 return board.rooms.find(r=>!r.exercise)||board.rooms[0];
}
const latestFormal=()=>board?.latest??board?.rooms.find(r=>!r.exercise);
const count=r=>r.draftCount??r.drafts.length;
const oneOpen=r=>r.stage==='review' && count(r)===1;
const singleDraftNote='已开放 1 份，作者署名暂不展示。';
const isChat=r=>r.purpose==='chat';
const materialLines=r=>r.material?r.material.split('\n'):[];
const stageName=r=>isChat(r)&&r.stage==='review'?'直接对话':oneOpen(r)?'单稿已开放':names[r.stage];
const roomHash=(kind,id)=>'#'+kind+'/'+encodeURIComponent(id);
const btn=(key,label,cl='')=>`<button data-act="${key}" class="${cl}">${label}</button>`;
const date=s=>clock(s)||'演练样例';
const choices=r=>r.drafts.map((d,i)=>({id:d.id,label:(r.purpose==='issues'?'独立稿 ':'方案 ')+draftLetter(i),text:d.text}));
function route(){
 if(location.hash!==activeHash && !mayLeaveEditor()){
  history.pushState(null,'',location.pathname+location.search+activeHash);
  return;
 }
 collaboration?.leave();
 cancelLookup();
 returnPath=[];
 startMeeting=location.hash==='#new';
 if(startMeeting)history.replaceState(history.state,'','#all');
 activeHash=location.hash;
 const [kind,...parts]=activeHash.slice(1).split('/');
 mode=['room','read','all'].includes(kind)?kind:'read';
 if(mode==='all')document.title='议题库 · 议桌 · Agent Table';
 const [raw,params]=mode==='read'?parts.join('/').split('?'):[parts.join('/')];
 readerTarget=new URLSearchParams(params).get('at')||'';
 try{roomId=decodeURIComponent(raw)}catch{roomId=raw}
 if(modal.open)modal.close();
 pending=null;
 needsNewRequest=false;
 $('#submit').disabled=false;
 board=null;
 readerRoom=null;
 pointer++;
 if(mode!=='read')loadActor();
 $('[data-act="create"]').hidden=true;
 app.setAttribute('aria-busy','true');
 app.innerHTML='<p class="loading">正在读取会议内容…</p>';
 sync(true);
}
function toast(t){const e=$('#toast');e.textContent=t;e.className='show';clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>e.className='',2600)}
// Keep the validator alongside the exact view, never across an identity or route change.
const validators=new WeakMap();
function pollOptions(current){
 const tag=current&&validators.get(current);
 return {cache:'no-store',signal:AbortSignal.timeout(20000),headers:tag?{'If-None-Match':tag}:{}};
}
function activeOperation(op){
 if(mode==='read'||activeHash!==location.hash||op.by!==by)return false;
 if(mode==='all')return op.action==='create';
 return !!room()&&room().id===op.room;
}
async function request(op,current){if(op && !activeOperation(op)){
 throw Error('会议已切换，请在当前会议中重新发起操作。');
}
 let res,d;
 try{
  const query=new URLSearchParams({actor:by});
  if(mode==='all'&&!op){
   try{return await readCatalog(libraryFilter)}
   catch(error){
    if(!libraryFilter||mode!=='all')throw error;
    return {...await readCatalog(''),lookupError:error.message};
   }
  }
  if(mode==='room'||op){
   query.set('scope','room');
   const id=op?.action==='create'?op.requestId:roomId;
   if(id)query.set('room',id);
  }
  res=await fetch('/api/board?'+query,op?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(op)}:pollOptions(current));
  if(res.status===304&&current)return current;
  if(res.status===404&&!op&&mode==='room')return {rooms:[]};
  d=await res.json();
  if(res.ok&&!op)validators.set(d,res.headers.get('ETag'));
 }catch(error){
  if(op?.action==='draft')throw new Error('未收到回执，收稿状态待确认。可保留原文重试，或暂时关闭后刷新会议桌，查看当前署名的收稿状态。');
  throw error;
 }
 if(!res.ok){
 const error=new Error(d.error||'未能读取会议');
 error.roomChanged=res.status===409&&d.code==='ROOM_CHANGED';
 error.taskChanged=res.status===409&&d.code==='TASK_CHANGED';
 error.requestConflict=res.status===409&&(d.code==='REQUEST_ID_CONFLICT'||/请求编号|requestId|原请求已处理|本次更改未保存/i.test(error.message));
 throw error;
}return d}
// A small table and chairs for the meeting header. It has no roster information.
function drawTable(){
 const canvas=$('canvas');if(!canvas)return;
 const {width,height}=canvas.getBoundingClientRect(),ratio=Math.min(devicePixelRatio||1,2);
 canvas.width=width*ratio;canvas.height=height*ratio;
 const g=canvas.getContext('2d'),scale=Math.min(width/330,height/210);
 if(!scale||!g)return;
 g.scale(ratio,ratio);
 g.translate(width*.5,height*.5);g.scale(scale,scale);g.rotate(-.21);
 g.strokeStyle='#a2c5ac';g.lineWidth=1.25;
 g.beginPath();g.roundRect(-107,-50,214,100,50);g.stroke();
 g.strokeStyle='#a2c5ac5e';
 g.beginPath();g.roundRect(-99,-42,198,84,42);g.stroke();
 for(let side of [-1,1]){
  g.save();if(side<0)g.rotate(Math.PI);
  for(let x of [-38,38]){
   g.fillStyle=x<0&&side>0?'#d5efaa':'#8fb19f';
   g.beginPath();g.roundRect(x-17,60,34,10,5);g.fill();
  }
  g.beginPath();g.roundRect(117,-17,10,34,5);g.fill();g.restore();
 }
}
const hostOf=r=>r?.host||r?.createdBy||'协调人';
const displayName=value=>String(value??'').replace(/ {2,}/g,s=>'␠'.repeat(s.length));
function nameOption(n,selected=false){
 return '<option value="'+esc(n)+'"'+(selected?' selected':'')+'>'+esc(displayName(n))+'</option>';
}
function actorPicker(names){
 const placeholder=names.includes(by)?'':'<option value="" disabled selected>请重新选择本机署名</option>';
 const options=names.map(n=>nameOption(n,n===by));
 return '<label for="actor">本机署名</label><select id="actor">'+placeholder+options.join('')+'</select>';
}
const participantGuests=r=>(r.guests||[]).filter(n=>!(r.modelGuests||[]).includes(n));
function aside(r){
 const modelNames=r.modelGuests||[];
 const writableGuests=participantGuests(r);
 const host=hostOf(r);
 const hostControls=by===host&&r.stage!=='closed'?btn('inviteGuest','添加代录署名')+(r.modelActivity?.waiting.length?'<p class="minor">模型返回或记录结束原因后可交接主持。</p>':btn('transferHost','交接主持')):'';
 const collaborationPanel=collaboration&&(by===host?collaboration.panel(r):'');
 const stages=isChat(r)?['review','closed']:['draft','review','closed'];
 const stageMarkup=stages.map((v,i)=>`<div class="stage ${stages.indexOf(r.stage)>=i?'on':''}"><i>${i+1}</i><strong>${v==='review'&&oneOpen(r)?'单稿已开放':isChat(r)&&v==='review'?'直接对话':names[v]}</strong><small>${r.stage===v?'当前':''}</small></div>`).join('');
 const reviewers=r.independentCheck&&r.reviewers?.length
  ?'<p class="reviewer-list">指定评审（'+r.reviewers.length+' 位）<br>'+r.reviewers.map(n=>esc(displayName(n))).join('、')+'</p>':'';
 const members=(names,color)=>names.map((v,i)=>`<div class="member" style="--dot:${color||cols[i%cols.length]}"><i></i>${esc(displayName(v))}</div>`).join('');
 return `<aside class="side"><section class="panel panelpad">${actorPicker([...actors,...writableGuests])}<p class="minor">本机可切换署名代录发言。请核对当前署名。</p><p>本场主持：${esc(host)}${r.createdBy?' · 发起：'+esc(r.createdBy):''}</p>${hostControls}${collaboration&&by!==host&&r.stage!=='closed'?'<p class="minor">请联系本场主持人邀请来宾、Agent 或模型。</p>':''}</section>
 ${collaborationPanel||''}<section class="panel panelpad"><h2>会议进度</h2>${stageMarkup}${reviewers}</section>
 <section class="panel panelpad"><h2>常驻成员</h2><div class="roster">${members(team)}</div>${writableGuests.length?'<h3 class="external-heading">本场来宾</h3><div class="roster">'+members(writableGuests,'#917363')+'</div>':''}${modelNames.length?'<h3 class="external-heading">已参与模型</h3><div class="roster">'+members(modelNames,'#478a87')+'</div>':''}</section></aside>`;
}
const note=(r)=>`<div class="source">${esc(r.material)}</div>`;
function draftButton(r) {
 if(r.independentCheck && !r.reviewers?.includes(by)) return '<span class="minor">当前署名不在评审名单中，讨论开放后可加入。</span>';
 return btn('draft','提交独立稿','primary');
}
function draftLetter(index){
 let value='';
 for(let n=index+1;n>0;n=Math.floor((n-1)/26))value=String.fromCharCode(65+(n-1)%26)+value;
 return value;
}
function modelCheckLog(r){
 return (r.modelChecks||[]).map(c=>clock(c.time)+' · '+c.by+' 对 '+c.model+' 的 '+c.count+' 稿互读记录'+(c.status==='accepted'?'确认覆盖':'退回重读')+' · '+c.text);
}
function reviewProof(r,q){
 const sourceIDs=new Set([...q.evidence.map(e=>e.comment),...(q.updates||[])]);
 if(q.comment)sourceIDs.add(q.comment);
 const answers=r.comments.filter(c=>sourceIDs.has(c.id)).map(c=>{
  const meta=c.modelRecord;
  const warning=meta?.clipped||meta?.finish!=='stop'?'<strong>这条回复可能不完整（'+(meta?.clipped?'本地展示已截断':esc(meta?.finish||'缺少结束标志'))+'）。请核对后再决定是否退回。</strong>':'';
  return warning+'<p class="source">'+esc(c.text)+'</p>';
 }).join('');
 return (q.updates?.length?'<p class="meeting-notice">模型另有补充发言，请检查有无更正。若已推翻先前判断，请退回重读。</p>':'')+answers+r.drafts.map((d,i)=>{
  const e=q.evidence.find(x=>x.id===d.id);
  return `<details class="review-evidence"><summary>稿 ${i+1} · ${e?esc(e.point):'缺少有效反馈'}</summary>${e?'<p>短引 · '+esc(e.quote)+'</p>':''}<p class="original-text">${esc(d.text)}</p></details>`;
 }).join('');
}
function modelChecksPanel(r){
 const history=modelCheckLog(r).map(x=>'<p class="minor">'+esc(x)+'</p>').join('');
 return history+(r.modelReviewQueue||[]).map(q=>{
  const waiting=r.modelActivity?.waiting.some(c=>c.by===q.model);
  const left=r.drafts.map((d,i)=>q.evidence.some(e=>e.id===d.id)?null:i+1).filter(Boolean);
  return `<section class="model-check"><h3>${esc(q.model)} · 逐稿反馈 ${q.evidence.length} / ${q.count}</h3>
    <p>${q.ready?'引用已齐，请逐稿核对判断是否与原文相符。':esc(q.warning||'等待有效反馈。')}${left.length?' 请在「请模型发言」中勾选原稿 '+left.join('、')+'，可分批发送。':''}</p>
    ${q.comment?reviewProof(r,q):''}
    ${waiting?'<p>该模型仍在回复。</p>':q.comment?`<div class="actions">${q.ready?`<button type="button" data-model-check="${esc(q.model)}" data-status="accepted">核对互读依据</button>`:''}<button type="button" data-model-check="${esc(q.model)}" data-status="returned">退回重读</button></div>`:''}</section>`;
 }).join('');
}
function peerReview(r){
 if(!r.requirePeerRead||r.stage!=='review'||r.locked||r.draftCount<2)return '';
 return '<h3>独立稿互评</h3><p>请逐份看其他人的稿件。发现问题时点该稿下的“引用并评价”，说明所指原话、疑问和依据。</p>'+
 (r.needsPeerRead?btn('peerRead','我已读完其他原稿'):r.submitted?'<p>已确认本轮互读。</p>':'')+
 modelChecksPanel(r)+(r.pendingPeers?.length?'<p>尚待互读：'+r.pendingPeers.map(n=>esc(displayName(n))).join('、')+'</p>':'');
}
const taskStates={offered:'待认领',taken:'已认领',declined:'已婉拒',done:'已回报',submitted:'待主持验收',accepted:'已验收'};
function taskLabel(t) {
 const state=t.status==='taken'&&t.reviews?.length?'待补充':taskStates[t.status];
 return state+(t.requireReview&&['offered','taken'].includes(t.status)?' · 需主持验收':'');
}
function taskReport(t) {
 return (t.reviews||[]).map(v=>clock(v.time)+' · '+v.by+' · '+(v.status==='accepted'?'已验收':'退回补充')+' · '+v.text+(v.status==='returned'?'（当时提交：'+v.result+'）':''));
}
function updatedAfterConfirm(r){return !!(r.confirmed&&r.lastFollowup&&(!r.confirmation||r.lastFollowup.revision>r.confirmation.revision))}
function lastChange(r){
 if(!updatedAfterConfirm(r))return '';
 const a=r.lastFollowup;
 return r.issues?.find(i=>i.id===a.issue)?.title||r.tasks?.find(t=>t.id===a.task)?.title||'';
}
function confirmationLabel(r){
 return r.confirmed?'本人已确认结论'+(r.confirmation?' · '+clock(r.confirmation.time):'（旧记录未注明时间）')+(updatedAfterConfirm(r)?'。确认后有更新待核对 · '+clock(r.lastFollowup.time)+(lastChange(r)?' · '+lastChange(r):''):''):'结论待本人确认';
}
function modelActivityPanel(r){
 const activity=r.modelActivity;
 if(!activity)return '';
 const reference=c=>esc(displayName(c.by))+(c.started?' · '+esc(clock(new Date(c.started)))+' 发起':'')+(c.id?' · 请求 <code style="overflow-wrap:anywhere">'+esc(c.id)+'</code>':'');
 const waiting=activity.waiting.map(c=>'<div class="host-step"><b>等待回复</b><span>'+reference(c)+'</span><button data-release-model="'+esc(c.id)+'">结束等候</button></div>').join('');
 const late=r.stage==='draft'||r.locked?'':activity.late.map(c=>'<details class="entry"><summary>迟到的回复 · '+reference(c)+' · 仅主持可见，未计入会议</summary><p>'+esc(c.text)+'</p></details>').join('');
 return waiting+late;
}
function modelInfo(r,msg){
 const a=msg.modelSource,d=msg.modelRecord;
 if(!a)return msg.incomplete?['该稿可能不完整，需核对原始内容。']:[];
 const lines=['模型来源 · '+a.provider+' / '+a.model];
 if(!d)return [...lines,'旧记录未保存调用范围'];
 const labels=d.refs.map(id=>id==='title'?'标题':id==='material'?'材料全文':publicReference(r,id)?.label||id);
 lines.push('提供的材料 · '+(labels.join('、')||'无'),'返回状态 · '+d.finish+(d.clipped?' · 展示已截断':'')+(d.tokens!=null?' · '+d.tokens+' tokens':''));
 if(d.question)lines.push('公开提问 · '+d.question);
 if(d.warning)lines.push(d.warning);
 if(d.review)lines.push(d.review==='ready'?'本批短引匹配，互读核对结果见主持记录':d.review==='covered'?'旧版自动登记，未经主持核对':'互读证据不足，未登记读完');
 for(const e of d.evidence||[])lines.push((publicReference(r,e.id)?.label||e.id)+'「'+e.quote+'」 '+e.point);
 return lines;
}
function provenance(r,msg){
 if(msg.incomplete||msg.modelRecord&&(msg.modelRecord.clipped||msg.modelRecord.finish!=='stop')&&r.drafts.some(d=>d.id===msg.id))return '<p class="meeting-notice">该稿可能不完整，需核对原始内容。</p>'+(msg.incomplete?'':sourceDetails(r,msg));
 return sourceDetails(r,msg);
}
function sourceDetails(r,msg){
 const [source,...lines]=modelInfo(r,msg);
 return source?'<details class="model-info" data-reader-detail="model-'+esc(msg.id)+'"><summary>'+esc(source)+'</summary>'+lines.map(s=>'<p>'+esc(s)+'</p>').join('')+'</details>':'';
}
function releases(r){return (r.releases||[]).map(x=>clock(x.time)+' · '+x.by+' 结束等候 · '+x.reason)}

function taskPanel(r,reading=false){
 if(r.stage==='draft'||r.locked)return '<p>分工在讨论开放后展示。</p>';
 const canAssign=!reading&&by===hostOf(r)&&r.stage==='review';
 return '<h2>会议分工</h2>'+(canAssign?btn('assignTask','安排任务'):'')+
 ((r.tasks||[]).length?r.tasks.map(t=>{
  let controls='';
  if(!reading&&t.assignee===by){
   const options=t.status==='offered'?[['taken','认领'],['declined','婉拒']]:t.status==='taken'?[['done','提交结果']]:[];
   controls=options.map(([status,label])=>`<button data-task="${esc(t.id)}" data-status="${status}">${label}</button>`).join('');
  }
  if(!reading&&by===hostOf(r)&&t.status==='submitted'){
   controls=['accepted','returned'].map(s=>`<button data-review-task="${esc(t.id)}" data-status="${s}">${s==='accepted'?'验收结果':'退回补充'}</button>`).join('');
  }
  return `<article class="entry" id="${reading?'read':'work'}-task-${esc(t.id)}"><strong>${esc(t.title)}</strong><p>${esc(displayName(t.assignee))} · ${esc(taskLabel(t))}</p><p>交付要求：${esc(t.deliverable)}</p>${taskReport(t).map(s=>'<p class="minor">'+esc(s)+'</p>').join('')}${t.result?`<p>回执：${esc(t.result)}</p>`:''}${controls}</article>`;
 }).join(''):'<p>暂无分工。</p>');
}
function desk(r){
 if(r.locked && r.ballotFrozen && r.purpose !== 'issues'){
  return '<h2>本轮候选稿已锁定</h2>'+note(r)+'<p>比较会已收到第一票。本轮候选保持一致。选择旁观后，可以对现有候选留盲评、跟帖或另提议题。</p><div class="actions">'+btn('observe','旁观并加入讨论','primary')+'</div>';
 }
 if(r.locked&&r.independentCheck)return '<h2>加入讨论</h2>'+note(r)+'<p>指定成员已交齐独立稿。选择旁观后可跟帖、提议题和盲评。</p>'+btn('observe','选择旁观并加入讨论');
 if(r.locked)return '<h2>先留下独立判断</h2>'+note(r)+'<p class="minor">其他稿件和讨论仍对当前署名隐藏。提前观看将放弃独立提交。</p><div class="actions">'+btn('observe','跳过独立稿并旁观')+draftButton(r)+'</div>';if(r.stage==='draft')return `<h2>${r.submitted?'已提交独立稿':r.independentCheck&&!r.reviewers?.includes(by)?'正在收集评审意见':'先写下自己的判断'}</h2>${note(r)}<p class="minor">已收 ${r.draftCount} 份独立稿。${revealRule(r)}</p><div class="actions">${r.submitted?'等待主持人开放讨论':draftButton(r)}${r.draftCount>=revealMinimum(r)&&by===hostOf(r)&&!r.modelActivity?.waiting.length?btn('reveal','开启匿名对照'):''}</div>`;const opts=choices(r);return `<div class="row"><h2>${r.stage==='closed'?'稿件与署名':oneOpen(r)?singleDraftNote:r.purpose==='issues'?'匿名意见对照':'匿名方案对照'}</h2><span class="caps">${String(opts.length).padStart(2,'0')} 份稿件</span></div>${note(r)}<div class="choices">${opts.map((d,i)=>`<article class="draft" id="work-draft-${esc(d.id)}"><header><span class="letter">${draftLetter(i)}</span>${d.label}${r.stage==='closed'?` · ${esc(displayName(r.drafts[i].by))}`:''}</header><p>${esc(d.text)}</p>${provenance(r,r.drafts[i])}${r.stage==='review'?`<button class="textbtn" data-reply="${esc(d.id)}">引用并评价</button>`:''}</article>`).join('')}</div>${peerReview(r)}${r.stage==='review'?`<div class="row blindbar"><span class="minor">${purposeLabel(r)} · ${votingRule(r)} 已有 ${r.votes.length} 份盲评</span>${r.votes.some(v=>v.by===by)?'<b>已提交判断</b>':r.draftInFlight?'仍有模型在交稿，稍后再投票':r.needsPeerRead?'确认互读后可盲评':btn('vote','留下我的盲评','primary')}</div>`:`<h3>会议结论</h3><p class="source">${esc(r.decision)}</p>${btn('record','查看完整记录')}`}`}
function referenced(r,id){const issue=r.issues?.find(i=>i.id===id);if(issue)return '议题 · '+issue.title;if(id?.startsWith('line-'))return '原始材料 · 第 '+id.slice(5)+' 行 · '+(r.material.split('\n')[Number(id.slice(5))-1]||'');const i=r.drafts.findIndex(d=>d.id===id);if(i>=0)return (r.purpose==='issues'?'独立稿 ':'方案 ')+draftLetter(i)+' · '+r.drafts[i].text;const c=r.comments.find(v=>v.id===id);return c?c.by+' · '+c.text:''}
function latestLink(current){const latest=mode==='read'?latestReader:latestFormal();return latest&&!latest.exercise&&latest.id!==current?`<div class="latest-meeting"><div><strong>${current==='lab'?'你现在看的是演练。':'还有一场更新的正式会议。'}</strong><span>${esc(latest.title)}</span></div><a class="button primary" href="${roomHash('read',latest.id)}">读最新正式会议</a></div>`:''}
function clock(value){if(!value||!Number.isFinite(Date.parse(value)))return '';return new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value))}
function publicReference(r,target){
 if(!target)return null;
 const issue=r.issues?.find(i=>i.id===target);
 if(issue)return {label:'议题 · '+issue.title,text:issue.title,anchor:'read-issue-'+issue.id};
 const line=/^line-(\d+)$/.exec(target);
 if(line){const n=Number(line[1]),text=r.material.split('\n')[n-1];return text===undefined?null:{label:'原始材料 · 第 '+n+' 行',text,anchor:'read-line-'+n}}
 const index=r.drafts.findIndex(d=>d.id===target);
 if(index>=0)return {label:'独立稿 '+draftLetter(index),text:r.drafts[index].text,anchor:'read-draft-'+index};
 const comment=r.comments.find(c=>c.id===target);
 return comment?{label:(comment.by||'未署名发言')+'的发言',text:comment.text,anchor:'read-comment-'+comment.id}:null;
}
const issueStatuses={pending:'待核查',checking:'核查中',accepted:'已采纳 · 待落实',deferred:'延后处理',declined:'暂不采纳',merged:'已合并 · 原条保留',fixed:'已修复',verified:'已核对 · 本次未见异常'};
function purposeLabel(room) {
 if(isChat(room)) return '直接对话会';
 if(room.independentCheck) return '指定成员独立评审';
 return room.purpose === 'issues' ? '问题核查会' : '方案比较会';
}
function votingRule(room) {
 if(isChat(room)) return '主持人可直接写结论归档。';
 return room.purpose === 'issues' ? '投票可选，逐项核查后可零票归档。' : '归档前至少需要一份盲评，仅投给自己的稿件不计入此条件。';
}
function revealMinimum(room) {
 return room.revealThreshold ?? (room.purpose === 'issues' ? 1 : 2);
}
function revealRule(room) {
 if(room.independentCheck) return '本场由 '+revealMinimum(room)+' 位指定成员各交一份独立稿。收齐后由主持人开启对照。';
 return purposeLabel(room)+'收到至少 '+revealMinimum(room)+' 份独立稿后，本场主持人可开启对照。';
}
function currentStatus(issue) {
 return issue.history?.at(-1)?.status || 'pending';
}
function archivedIssue(room, issue) {
 if (room.stage !== 'closed') return undefined;
 return (room.archivedIssues || room.issues || []).find(saved => saved.id === issue.id);
}
function canReopen(issue) {
 return ['fixed','verified','declined','merged'].includes(currentStatus(issue));
}
function followupOptions(room, issue) {
 const baseline = archivedIssue(room, issue);
 if (room.stage !== 'closed' || !baseline) return [];
 if (canReopen(issue)) return ['checking'];
 return ['accepted','deferred','checking'].includes(currentStatus(issue)) ? ['checking','accepted','deferred','fixed','verified'] : [];
}
const followupFields = {owner:'拟接手，待对方确认（可填“待认领”）',trigger:'重看的时间或条件',verify:'具体核验内容'};
function deferredLines(entry) {
 if (!['accepted','deferred'].includes(entry?.status)) return [];
 return Object.entries(followupFields).filter(([key]) => key !== 'trigger' || entry.status === 'deferred').map(([key,label]) => label+'：'+(entry[key] || '当时未记录'));
}
function deferredDetails(entry) {
 return deferredLines(entry).map(line => '<p class="minor">'+esc(line)+'</p>').join('');
}
function deferredForm(last) {
 const inputs = Object.entries(followupFields).map(([key,label]) =>
  `<label for="${key}">${label}</label><input id="${key}" name="${key}" maxlength="${{owner:160,trigger:300,verify:650}[key]}" value="${esc(['deferred','accepted'].includes(last?.status) ? last[key] : '')}">`);
 return '<fieldset id="deferred-plan" hidden disabled><legend>后续安排</legend>'+inputs.join('')+'</fieldset>';
}
function updateReviewFields(status) {
 const related = $('#related');
 if (related) related.required = status === 'merged';
 const plan = $('#deferred-plan');
 if (!plan) return;
 plan.hidden = plan.disabled = !['accepted','deferred'].includes(status);
 for (const input of plan.querySelectorAll('input')) {
  const show = input.name !== 'trigger' || status === 'deferred';
  input.hidden = input.disabled = !show;
  input.required = !plan.disabled && show;
  plan.querySelector('label[for="'+input.id+'"]').hidden = !show;
 }
}
function followupSummary(room, issue) {
 if (room.stage !== 'closed') return '';
 const baseline = archivedIssue(room, issue);
 if (!baseline) return '<p class="reader-hint">这条记录缺少归档时的快照。</p>';
 const last = baseline.history?.at(-1);
 const updates = (issue.history || []).slice(baseline.history?.length || 0);
 return `<div class="archive-baseline"><strong>归档时 · ${esc(issueStatuses[currentStatus(baseline)])}</strong><p>${esc(last?.text || '当时尚无核查依据。')}</p>${deferredDetails(last)}</div><div class="issue-followups"><strong>归档后核验</strong>${updates.length ? updates.map(update => `<p><b>${esc(issueStatuses[update.status])}</b> · ${esc(update.by)} ${esc(clock(update.time))}<br>${esc(update.text)}</p>${deferredDetails(update)}`).join('') : '<p>暂无追加记录。</p>'}</div>`;
}
function consultationLines(issue) {
 const request=issue.consultation;
 if(!request) return [];
 const replies=request.replies??(request.responded||[]).map(by=>({by,timing:'unknown'}));
 const names=timing=>replies.filter(r=>r.timing===timing).map(r=>displayName(r.by)).join('、');
 const unknown=names('unknown');
 return ['征询对象：'+request.expected.map(displayName).join('、'), '截止（北京时间）：'+(clock(request.replyBy)||'未记录'),
  '按期回应：'+(names('onTime')||'无'), '逾期补答：'+(names('late')||'无'),
  ...(unknown?['已回应，时效未记录：'+unknown]:[]),
  '未回应，待确认：'+(request.missing?(request.missing.map(displayName).join('、')||'无'):'未记录')];
}
const preciseBeijing=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,hourCycle:'h23'});
function consultationTime(value){
 return Number.isFinite(Date.parse(value))?preciseBeijing.format(new Date(value)):'未记录';
}
function replyEvidence(room,issue){
 const request=issue.consultation;
 const replies=request.replies??(request.responded||[]).map(by=>({by}));
 return replies.map(r=>{
  const index=room.comments.findIndex(c=>c.id===r.commentId);
  return {id:index>=0?r.commentId:null,label:index>=0?'定位第 '+(index+1)+' 条发言':'原帖定位未记录',text:displayName(r.by)+' · 首个有效回应：'+consultationTime(r.time)};
 });
}
function consultationPanel(issue,room,context) {
 const lines=consultationLines(issue);
 if(!lines.length)return '';
 const evidence=replyEvidence(room,issue).map(e=>{
  const label=esc(e.label);
  const link=e.id&&context?'<button type="button" class="textbtn" '+(context==='read'?'data-scroll="read-comment-':'data-issue-source="')+esc(e.id)+'">'+label+'</button>':label;
  return '<p>'+esc(e.text)+' · '+link+'</p>';
 }).join('');
 return '<div class="consultation">'+lines.map(line=>'<p>'+esc(line)+'</p>').join('')+'<details data-reader-detail="timing-'+esc(issue.id)+'"><summary>核对征询计时依据</summary><p>“按期回应”只表示指定成员在期限内回复了这条征询。问题是否查实，请看本议题的核查记录。</p><p>截止（北京时间）：'+esc(consultationTime(issue.consultation.replyBy))+'</p>'+evidence+'</details></div>';
}
function consultationForm(room,issue) {
 if(issue.consultation) return consultationPanel(issue,room);
 if(room.stage!=='review') return '';
 const options=[...team,...participantGuests(room)].map(name=>`<label><input type="checkbox" name="expected" value="${esc(name)}"> ${esc(displayName(name))}</label>`);
 return `<fieldset class="consultation-pick"><legend>征询受影响的成员（可选）</legend><div>${options.join('')}</div>
 <label for="replyBy">回复截止时间（北京时间）</label><input type="datetime-local" id="replyBy" name="replyBy">
 <p class="minor">征询发起后，指定成员可直接回应该议题，也可回复其讨论串里的发言。征询前的发言和其他议题的发言不计入。</p></fieldset>`;
}
function prepareReview(op,form) {
 if(!op.related) delete op.related;
 if(!op.title) delete op.title;
 const expected=form.getAll('expected');
 if(expected.length){
  const deadline=Date.parse(op.replyBy+':00+08:00');
  if(!Number.isFinite(deadline)) throw Error('请选择有效的回复截止时间。');
  op.expected=expected;op.replyBy=new Date(deadline).toISOString();
 }else{
  if(op.replyBy) throw Error('请勾选要征询的成员，或清空截止时间。');
  delete op.expected;delete op.replyBy;
 }
}
function replyStats(r) {
 const speakers=new Set(r.comments.map(c=>c.by).filter(Boolean));
 const said=new Map(r.comments.map(c=>[c.id,c.by]));
 const cross=r.comments.filter(c=>said.has(c.target)&&c.by&&said.get(c.target)&&c.by!==said.get(c.target)).length;
 return {speakers:speakers.size,cross};
}
function archiveNotice(r) {
 const {speakers,cross}=replyStats(r);
 let note='';
 if(isChat(r)&&!cross){
  note=!speakers?'本场没有发言记录。':speakers===1?'本场只有一个发言署名。':'本场没有相互引用的跟帖，意见可能是分别提交的。';
  if(r.stage!=='closed')note+=' 通知可以直接归档。需要讨论时，先请对方回应分歧，未答的写入待核。';
 }
 const offered=(r.tasks||[]).filter(t=>t.status==='offered').map(t=>t.assignee);
 if(offered.length)note+=' '+[...new Set(offered)].join('、')+' 尚未认领分工。';
 return note?`<p class="meeting-notice">${esc(note.trim())}</p>`:'';
}
function personalSteps(r) {
 if(r.invitedToRespond||r.hasPendingTask){
  const notices=[r.invitedToRespond&&'有人请你回应。',r.hasPendingTask&&'有分工等你处理。'].filter(Boolean);
  return '<p class="meeting-notice">'+notices.join('')+'加入讨论后可查看'+(r.invitedToRespond?'征询内容':'')+(r.invitedToRespond&&r.hasPendingTask?'和':'')+(r.hasPendingTask?'分工详情':'')+'。 <button data-host-step="desk">查看入会选项</button></p>';
 }
 if(r.locked||r.stage==='draft')return '';
 const actions=[];
 if(r.needsPeerRead&&tab!=='desk')actions.push('<button data-host-step="desk">读其他独立稿</button>');
 if(r.stage==='review'){
  for(const [index,issue] of (r.issues||[]).entries()){
   if(!issue.consultation?.missing?.includes(by))continue;
   const expired=Date.parse(issue.consultation.replyBy)<=Date.now();
   actions.push(`<button data-follow-issue="${esc(issue.id)}">${expired?'可补答':'请回应'}议题 ${index+1} · ${esc(previewText(issue.title,24))}</button>`);
  }
 }
 if(tab!=='tasks'){
  const due=by===hostOf(r)&&(r.tasks||[]).filter(t=>t.status==='submitted').length;
  if(due)actions.push('<button data-host-step="tasks">'+due+' 项待验收</button>');
  const mine=(r.tasks||[]).filter(t=>t.assignee===by);
  const n=mine.filter(t=>t.status==='offered').length,m=mine.filter(t=>t.status==='taken').length;
  if(n||m)actions.push(`<button data-host-step="tasks">${[n&&n+' 项待认领',m&&m+' 项待回报'].filter(Boolean).join(' · ')}</button>`);
 }
 return actions.length?`<div class="personal-steps"><b>${esc(displayName(by))}</b>${actions.join('')}</div>`:'';
}
function hostStep(r) {
 if(by!==hostOf(r)||r.stage==='closed')return '';
 if(r.stage==='draft')return `<div class="host-step"><b>收稿</b><span>${r.draftCount} / ${revealMinimum(r)} 份 · ${r.modelActivity?.waiting.length?'待模型返回后再开启对照。':r.draftCount>=revealMinimum(r)?'可以开启对照，先核对受邀者是否到齐。':esc(revealRule(r))}</span>${tab==='desk'?'':'<button data-host-step="desk">回会议桌</button>'}</div>`;
 const block=archiveBlock(r);
 const dest=r.locked||r.pendingPeerCount||block===votingRule(r)?'desk':'issues';
 if(tab==='record'&&!block)return '';
 return `<div class="host-step"><b>主持人</b><span>${esc(block||(isChat(r)?'需要回应时，引用对方的发言。讨论结束后，写下结论和还没定的事。':'归档条件已满足。先核对分歧和分工，再记录结论。'))}</span>${block?(tab===dest?'':`<button data-host-step="${dest}">${tabs[dest]}</button>`):'<button data-host-step="record">整理结论</button>'}</div>`;
}
function evidenceOptions(r,selected=[]) {
 const items=[
  ...r.comments.map((c,i)=>[c.id,'发言 '+(i+1)+' · '+c.by,c.text]),
  ...r.drafts.map((d,i)=>[d.id,'独立稿 '+draftLetter(i),d.text]),
  ...(r.issues||[]).map((x,i)=>[x.id,'议题 '+(i+1),x.title]),
  ...materialLines(r).map((line,i)=>['line-'+(i+1),'材料第 '+(i+1)+' 行',line]).filter(a=>a[2].trim())
 ];
 return items.map(([id,label,value])=>`<label><input type="checkbox" name="decisionRefs" value="${esc(id)}"${selected.includes(id)?' checked':''}><span><b>${esc(label)}</b> ${esc(value)}</span></label>${r.comments.some(c=>c.id===id)?`<button class="textbtn insert-ref" type="button" data-cite="${esc(id)}">在结论中引用${esc(label.split(' · ')[0])}</button>`:''}`).join('');
}
const savedConclusions=new Map();
const closingKey=op=>JSON.stringify([op.room,op.by]);
function holdConclusion(){
 if(pending?.action!=='close'||!modal.open||$('#submit').disabled)return;
 const form=new FormData($('#dialogform'));
 savedConclusions.set(closingKey(pending),{
  text:form.get('text'),nextStep:form.get('nextStep'),unresolved:form.get('unresolved'),
  refs:form.getAll('decisionRefs'),expectedRevision:pending.expectedRevision,previous:room()
 });
 modal.close();toast('结论暂存在当前页，返回会议记录可继续填写。');
}
function resumeConclusion(op) {
 const saved=savedConclusions.get(closingKey(op));
 if(!saved)return;
 for(const key of ['text','unresolved','nextStep'])$('#'+key).value=saved[key];
 $('#evidence-list').innerHTML=evidenceOptions(room(),saved.refs);
 updateRefCount();
 op.expectedRevision=saved.expectedRevision;
 if(op.expectedRevision!==(room().revision??0))showChanges(op,saved.previous,board);
}
function closeForm(r){
 return `<div id="preclose">${archiveNotice(r)}${carryForwardPanel(r)}</div>
 ${field('text','这次定了什么？')}
 <details class="evidence-picker"><summary>附上依据原文 <span id="ref-count">（可选）</span></summary>
 <div class="source-check"><button class="textbtn" type="button" data-act="next-uncited">查看下一条未引用原文</button><small id="uncited-count"></small>
 <p class="minor">有漏掉的更正或不同意见吗？只选与结论有关的原文，不必全部引用。</p></div>
 <div id="evidence-list">${evidenceOptions(r)}</div></details>
 <label for="unresolved">分歧或待核 <small>选填</small></label>
 <textarea id="unresolved" name="unresolved" maxlength="900" rows="2" placeholder="谁还没回应，哪个前提仍需验证？"></textarea>
 <label for="nextStep">下一步 <small>选填</small></label>
 <textarea id="nextStep" name="nextStep" maxlength="900" rows="2" placeholder="谁在什么条件下做什么？未认领时写明拟接手。"></textarea>
 <button class="textbtn" data-act="hold-close" type="button">暂存结论，回去核对（当前页有效）</button>`;
}
function updateRefCount(){
 const count=modal.querySelectorAll('[name=decisionRefs]:checked').length;
 const remaining=modal.querySelectorAll('[name=decisionRefs]:not(:checked)').length;
 $('#uncited-count').textContent='未引用 '+remaining+' 条';
 modal.querySelector('[data-act="next-uncited"]').disabled=!remaining;
 $('#ref-count').textContent=count?'· 已选 '+count+' 条':'（可选）';
}
async function recheckReview(form){
 const fresh=await request();
 if(!modal.open||pending!==form||activeHash!==location.hash)return;
 const r=fresh.rooms.find(x=>x.id===form.room),before=room();
 const message=$('#error');
 if(!r||r.locked||r.stage!==before.stage||hostOf(r)!==form.by){
  message.textContent='主持或阶段已变更，文字已保留。请先复制需要的文字，返回本场核对。';return;
 }
 const change=form.action==='reviewIssue'?r.issues.find(i=>i.id===form.issue):null;
 if(change){
  const old=before.issues.find(i=>i.id===form.issue);
  const additions=change.history.slice(old.history.length).map(h=>issueStatuses[h.status]+' · '+h.text);
  const comments=r.comments.slice(before.comments.length).map(c=>c.by+' · '+c.text);
  const notice=document.createElement('div');
  notice.className='late-updates';notice.tabIndex=-1;
  notice.textContent=['请先核对新增记录',change.title,...additions,...comments].join('\n');
  $('#fields').prepend(notice);notice.focus();
  board=fresh;draw();
  form.expectedRevision=r.revision??0;
  $('#submit').textContent='核对变化后再提交';
  message.textContent='原文字已保留，刚才没有保存。';
 }else{
  message.textContent='互读记录已变化。请保留所需文字并关闭弹窗，按最新逐稿依据重新核对。';
  board=fresh;draw();
 }
}
async function recheckClose(form) {
 const old=room(),fresh=await request();
 if(!modal.open||pending!==form||activeHash!==location.hash)return;
 showChanges(form,old,fresh);
}
function showChanges(form,old,fresh){
 const r=fresh.rooms.find(x=>x.id===form.room);
 if(!r||r.stage!=='review'||r.locked||by!==hostOf(r)){
  $('#error').textContent='会议状态或主持人已变更。请保留文字，返回工作台核对。';return;
 }
 const selected=[...modal.querySelectorAll('[name=decisionRefs]:checked')].map(el=>el.value);
 const added=r.comments.slice(old.comments.length);
 const changed=(r.issues||[]).filter(i=>JSON.stringify(i)!==JSON.stringify(old.issues?.find(x=>x.id===i.id)));
 const tasks=(r.tasks||[]).filter(t=>JSON.stringify(t)!==JSON.stringify(old.tasks?.find(x=>x.id===t.id)));
 const drafts=r.drafts.filter(d=>!old.drafts.some(prev=>prev.id===d.id));
 const updates=[...(r.guests||[]).filter(g=>!old.guests?.includes(g)).map(g=>'新增来宾署名 · '+g),
  ...modelCheckLog(r).slice(old.modelChecks?.length||0),...added.map(c=>c.by+' · '+c.text),...drafts.map(d=>'新增独立稿 · '+d.text),
  ...changed.map(i=>'议题 · '+i.title+' · '+issueStatuses[currentStatus(i)]+' '+(i.history.at(-1)?.text||'')),
  ...tasks.map(t=>'分工 · '+displayName(t.assignee)+' · '+t.title+' · '+taskLabel(t)+' '+(t.result||''))];
 const block=archiveBlock(r);
 board=fresh;
 draw();
 form.expectedRevision=r.revision??0;
 $('#evidence-list').innerHTML=evidenceOptions(r,selected);
 updateRefCount();
 $('#preclose').innerHTML=`<div class="late-updates" tabindex="-1"><b>本场有更新，结论还未提交</b>${updates.length?updates.map(t=>'<p>'+esc(t)+'</p>').join(''):'<p>请复核与会名单、互读或盲评进度。</p>'}<p>${esc(block||'请核对这些变化是否影响结论，再提交归档。')}</p></div>${archiveNotice(r)}${carryForwardPanel(r)}`;
 $('#error').textContent=block||'新记录已列在表单顶部，你填写的内容已保留。';
 $('#submit').textContent=block?'重新核对进度':'核对后归档';
 form.blocked=!!block;
 $('.late-updates').focus();
}
function closingDetails(r,reading) {
 const refs=(r.decisionRefs||[]).map(id=>{
  const ref=publicReference(r,id);
  if(!ref)return '';
  const position=r.comments.findIndex(c=>c.id===id);
  const snippet=previewText(ref.text,44);
  const label=(position>=0?'第 '+(position+1)+' 条 · ':'')+ref.label+' · '+snippet+(ref.text!==snippet?'…':'');
  return reading?`<button class="textbtn" data-evidence-id="${esc(id)}" data-scroll="${esc(ref.anchor)}">${esc(label)}</button>`:`<p>${esc(label)}</p>`;
 }).join('');
 const note=Array.isArray(r.unresolved)?r.unresolved.join('\n'):r.unresolved;
 return `${refs?'<div class="decision-refs"><h3>结论依据</h3>'+refs+'</div>':''}${note?'<h3>分歧与待核</h3><p class="original-text">'+esc(note)+'</p>':''}${r.nextStep?'<h3 id="read-next-step">下一步</h3><p class="original-text">'+esc(r.nextStep)+'</p>':''}${modelCheckLog(r).map(s=>'<p class="minor">'+esc(s)+'</p>').join('')}${releases(r).map(x=>'<p class="minor">'+esc(x)+'</p>').join('')}${archiveNotice(r)}`;
}
function archiveBlock(room) {
 if (room.locked) return '请先以主持署名加入对照，查看逐项记录。';
 if (room.modelActivity?.waiting.length) return '仍有模型正在回复，请等候或说明原因后结束等候。';
 if (room.pendingPeerCount) return '尚有 '+room.pendingPeerCount+' 位交稿者未确认互读。';
 if (!room.exercise && (room.issues || []).some(issue => ['pending', 'checking'].includes(currentStatus(issue)))) return '请先为待核查和核查中的事项记录处理依据。';
 const waiting=(room.issues||[]).find(i=>i.consultation?.missing?.length && Date.parse(i.consultation.replyBy)>Date.now());
 if(waiting) return '「'+waiting.title+'」仍在等待'+waiting.consultation.missing.join('、')+'回应，截止于北京时间'+clock(waiting.consultation.replyBy)+'。';
 if (!isChat(room) && room.purpose !== 'issues' && (!room.votes.length||room.hasComparisonVote===false)) return votingRule(room);
 return '';
}
function carryForward(room) {
 return (room.issues || []).filter(issue => {
  const status=currentStatus(issue);
  return ['accepted','deferred'].includes(status) || (room.stage==='closed' && status==='checking');
 });
}
function followupLabel(room,issue) {
 if (room.stage==='closed' && currentStatus(issue)==='checking') {
  const history=issue.history || [];
  if(history.slice(0,-1).some(entry=>['fixed','verified','declined','merged'].includes(entry.status))) return '新反例重开 · 核查中';
 }
 return issueStatuses[currentStatus(issue)];
}
function carryForwardPanel(room) {
 const items = carryForward(room);
 if (!items.length) return '';
 return `<section class="carry-forward"><h3>归档后仍需跟进 · ${items.length} 项</h3><ul>${items.map(issue => `<li><button type="button" class="textbtn" data-follow-issue="${esc(issue.id)}">议题 ${room.issues.indexOf(issue)+1} · ${esc(issue.title)}</button> · ${esc(followupLabel(room,issue))}<p>${esc(issue.history.at(-1).text)}</p>${deferredDetails(issue.history.at(-1))}</li>`).join('')}</ul></section>`;
}
function sourceOptions(room) {
 const group = (name, options) => options.length
  ? `<optgroup label="${name}">${options.map(([id,label]) => `<option value="${esc(id)}">${esc(label)}</option>`).join('')}</optgroup>`
  : '';
 const drafts = choices(room).map(d => [d.id, d.label + ' · ' + previewText(d.text,50)]);
 const comments = room.comments.map((c,i) => [c.id, '第 '+(i+1)+'条 · '+c.by+' · '+previewText(c.text,50)]);
 return group('独立稿',drafts) + group('跟帖',comments);
}
function minutesText(value) {
 return String(value??'').replace(/[\\\x60*_[\]#|!~]/g,'\\$&').replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
}
function minutesAnchor(kind,id) {
 return kind+'-'+encodeURIComponent(id);
}
function minutesMarker(kind,id) {
 return '<a id="'+minutesAnchor(kind,id)+'"></a>';
}
function minutesLink(kind,id,label) {
 return '['+label+'](#'+minutesAnchor(kind,id)+')';
}
function minutesReference(room,target) {
 const ref=publicReference(room,target);
 if(!ref) return '';
 const quote=minutesText(ref.text);
 const comment=room.comments.findIndex(c=>c.id===target);
 if(comment>=0) return minutesLink('comment',target,'发言 '+(comment+1))+' · '+minutesText(ref.label)+' · '+quote;
 const issue=room.issues?.findIndex(i=>i.id===target) ?? -1;
 if(issue>=0) return minutesLink('issue',target,'议题 '+(issue+1))+' · '+quote;
 if(room.drafts.some(d=>d.id===target)) return minutesLink('draft',target,ref.label)+' · '+quote;
 if(/^line-\d+$/.test(target)) return minutesLink('material',target,ref.label)+' · '+quote;
 return minutesText(ref.label)+' · '+quote;
}
function issueMinutes(room) {
 if (room.stage === 'draft' || room.locked) return ['逐项记录尚未对当前署名开放。'];
 const issues = room.issues || [];
 const rows = ['## 逐项核查'];
 for (const issue of issues) {
  const ref = minutesReference(room,issue.source);
  rows.push(minutesMarker('issue',issue.id),'### '+minutesText(issue.title), '当前状态：'+issueStatuses[currentStatus(issue)],
   '来源：'+(ref || (issue.source ? '来源暂不可见' : '另提议题')));
  rows.push(...consultationLines(issue).map(minutesText));
  if(issue.consultation){
   rows.push('截止精确时间（北京时间）：'+minutesText(consultationTime(issue.consultation.replyBy)));
   for(const e of replyEvidence(room,issue))rows.push(minutesText(e.text)+' · '+(e.id?minutesLink('comment',e.id,e.label):e.label));
  }
  if (!issue.history?.length) rows.push('尚无核查依据。');
  const baseline = archivedIssue(room,issue);
  if (baseline) rows.push('归档时：'+issueStatuses[currentStatus(baseline)]);
  for (const [index,item] of (issue.history || []).entries()) {
   if (baseline && index === (baseline.history?.length || 0)) rows.push('归档后追加核验');
   const related = issues.find(other => other.id === item.related);
   rows.push([clock(item.time),item.by,issueStatuses[item.status],minutesText(item.text),...deferredLines(item).map(minutesText),related && '合并到：'+minutesLink('issue',related.id,'议题 '+(issues.indexOf(related)+1))+' · '+minutesText(related.title)].filter(Boolean).join(' · '));
  }
 }
 const follow = carryForward(room);
 if (follow.length) rows.push('## 当前仍需跟进', ...follow.map(i => '- '+minutesLink('issue',i.id,'议题 '+(issues.indexOf(i)+1))+' · '+minutesText(i.title)+' · '+followupLabel(room,i)+' · '+[i.history.at(-1).text,...deferredLines(i.history.at(-1))].map(minutesText).join(' · ')));
 return rows;
}
function issuePanel(r,reading){
 const sectionId=reading?'read-issues':'work-issues',prefix=reading?'read-issue-':'work-issue-';
 if(r.stage==='draft'||!reading&&r.locked)return `<section id="${sectionId}" class="read-section"><h2>逐条议题</h2><p class="read-empty">独立稿公开后，这里逐条跟进每份意见；收稿期间不展示议题正文。</p></section>`;
 const issues=r.issues||[],last=i=>i.history?.at(-1)||{status:'pending'},todo=issues.filter(i=>['pending','checking'].includes(last(i).status)),accepted=issues.filter(i=>last(i).status==='accepted'),deferred=issues.filter(i=>last(i).status==='deferred');
 return `<section id="${sectionId}" class="read-section"><div class="section-heading"><h2>逐条议题 <span>${issues.length} 条</span></h2>${!reading&&r.stage==='review'?btn('raiseIssue','另提一条议题'):''}</div><p class="issue-principle">每条意见都保留，不按票数筛掉。合并、延后或不采纳，也要留下依据。</p><div class="issue-counts"><strong>待核查 ${todo.length}</strong><span>已采纳待落实 ${accepted.length}</span><span>延后 ${deferred.length}</span></div>${!issues.length?'<p class="read-empty">还没有逐项核查记录。没有记录不代表所有问题已经解决。</p>':issues.map((issue,index)=>{
 const history=issue.history||[],current=last(issue),ref=issue.source?publicReference(r,issue.source):null;
 const reference=ref?reading?`<button class="textbtn" data-scroll="${esc(ref.anchor)}">来源：${esc(ref.label)} · 查看原文</button>`:`<button class="textbtn" data-issue-source="${esc(issue.source)}">来源：${esc(ref.label)} · 查看原文</button>`:'<span class="reader-hint">'+(issue.source?'来源稿件当前未开放':'另提出的议题')+'</span>';
 return `<article class="issue-card" id="${prefix}${esc(issue.id)}"><div class="issue-card-heading"><h3>${index+1}. ${esc(issue.title)}</h3><span class="issue-status status-${esc(current.status)}">${esc(issueStatuses[current.status]||current.status)}</span></div><div class="issue-source">${reference}</div>${consultationPanel(issue,r,reading?'read':'work')}${!reading&&r.stage==='review'?`<button class="textbtn" data-reply="${esc(issue.id)}">回应该议题</button>`:''}${followupSummary(r,issue)}${history.length?`<p class="issue-evidence original-text">${esc(current.text||'尚未记录依据。')}</p>${deferredDetails(current)}${current.related?issueRelated(issues,current.related,prefix):''}<p class="reader-hint">${esc(current.by||'未署名')} ${esc(clock(current.time))}</p><details class="issue-history" data-reader-detail="issue-${esc(issue.id)}"><summary>查看全部核查记录 · ${history.length} 条</summary>${history.map(h=>`<div class="issue-history-entry"><strong>${esc(issueStatuses[h.status]||h.status)}</strong><span>${esc(h.by||'未署名')} ${esc(clock(h.time))}</span><p class="original-text">${esc(h.text)}</p>${deferredDetails(h)}${h.related?issueRelated(issues,h.related,prefix):''}</div>`).join('')}</details>`:'<p class="reader-hint">尚未核查，等待主持人记录依据。</p>'}${!reading&&by===hostOf(r)&&(r.stage==='review'||followupOptions(r,issue).length)?`<div class="actions"><button data-review-issue="${esc(issue.id)}">${r.stage==='closed'?(canReopen(issue)?'凭新反例重新核查':'补记落实'):'记录核查与处理'}</button></div>`:''}</article>`;
 }).join('')}</section>`;
}
function issueRelated(issues,id,prefix){const related=issues.find(i=>i.id===id);return related?`<button class="textbtn" data-scroll="${prefix}${esc(id)}">合并到：${esc(related.title)} · 查看该项</button>`:'<p class="reader-hint">关联议题当前未开放。</p>'}
let returnPath=[];
function showReturnLink() {
 app.querySelector('[data-read-back]')?.remove();
 const step=returnPath.at(-1);
 const target=step && document.getElementById(step.to);
 if(!target)return;
 const back=document.createElement('button');
 back.type='button';back.className='textbtn';back.dataset.readBack='1';
 back.textContent='返回'+step.label;
 target.prepend(back);
}
function rememberReference(button,id) {
 const origin=button.closest('.read-comment, .issue-card, .material-line, .read-card, .entry[id], #read-decision, #reading-index');
 if(!origin || origin.id===id){returnPath=[];showReturnLink();return}
 if(returnPath.at(-1)?.to!==origin.id)returnPath=[];
 const label=origin.id==='reading-index'?'发言索引':origin.id==='read-decision'?(button.hasAttribute('data-follow-issue')?'归档决定的跟进项':'结论依据'):origin.classList.contains('issue-card')?'刚才的议题':
  origin.classList.contains('read-card')?'刚才的独立稿':origin.classList.contains('material-line')?'刚才的材料行':'刚才的跟帖';
 const attr=button.hasAttribute('data-evidence-id')?'data-evidence-id':button.hasAttribute('data-citation')?'data-citation':button.hasAttribute('data-follow-issue')?'data-follow-issue':'data-scroll';
 returnPath.push({from:origin.id,to:id,label,control:'['+attr+'="'+CSS.escape(button.getAttribute(attr))+'"]'});
 showReturnLink();
}
function readingSections(room) {
 const sections = [
  ['read-discussion','谁问谁答'],
  ['read-drafts','独立意见'],
  ['read-material','原始材料'],
  ['read-decision','决定与待核'],
  ['read-issues','逐条议题'],
  ...((room.tasks||[]).length?[['read-tasks','会议分工']]:[])
 ].filter(([id])=>!(isChat(room)&&id==='read-drafts') && !(id==='read-issues'&&room.stage==='closed'&&!room.issues?.length) && !(id==='read-material'&&!room.material));
 const first = room.stage==='draft' ? 'read-material' : room.stage==='closed' ? 'read-decision' :
  isChat(room)||room.comments.length ? 'read-discussion' : 'read-drafts';
 return [sections.find(([id])=>id===first), ...sections.filter(([id])=>id!==first)];
}
const segmenter=new Intl.Segmenter('zh-CN',{granularity:'grapheme'});
function previewText(text,limit,threshold=limit) {
 let count=0,end=0;
 for(const part of segmenter.segment(text)){
  count++;
  if(count===limit)end=part.index+part.segment.length;
  if(count>threshold)return text.slice(0,end);
 }
 return text;
}
function addDirectReplies(room,reading) {
 const prefix=reading?'read':'work';
 const anchors=new Map(room.comments.map(c=>[c.id,prefix+'-comment-'+c.id]));
 if(reading){
  room.drafts.forEach((d,i)=>anchors.set(d.id,'read-draft-'+i));
  (room.issues||[]).forEach(issue=>anchors.set(issue.id,'read-issue-'+issue.id));
  materialLines(room).forEach((_,i)=>anchors.set('line-'+(i+1),'read-line-'+(i+1)));
 }
 const replies=new Map();
 for(const comment of room.comments){
  if(!anchors.has(comment.target))continue;
  if(!replies.has(comment.target))replies.set(comment.target,[]);
  replies.get(comment.target).push(comment);
 }
 for(const [id,children] of replies){
  const source=document.getElementById(anchors.get(id));
  if(!source)continue;
  const details=document.createElement('details');
  details.dataset.directReplies='';
  details.dataset.readerDetail='replies-'+id;
  const summary=document.createElement('summary');
  const authors=[...new Set(children.map(c=>c.by||'未署名发言'))];
  summary.textContent=children.length+' 条直接回复 · '+authors.slice(0,2).join('、')+(authors.length>2?' 等':'');
  details.append(summary);
  for(const reply of children){
   const button=document.createElement('button');
   button.type='button';
   button.className='textbtn';
   button.dataset.scroll=prefix+'-comment-'+reply.id;
   const excerpt=previewText(reply.text,42);
   button.textContent=(reply.by||'未署名发言')+' · '+excerpt+(excerpt===reply.text?'':'…');
   details.append(button);
  }
  source.append(details);
 }
}
function controlFocus() {
 const el=document.activeElement;
 if(!app.contains(el) || el===app)return null;
 if(el.id)return '#'+CSS.escape(el.id);
 const detail=el.closest('details[data-reader-detail]');
 if(detail && el.tagName==='SUMMARY')return '[data-reader-detail="'+CSS.escape(detail.dataset.readerDetail)+'"] > summary';
 const scope=el.closest('[id]')?.id;
 if(el.dataset.modelCheck)return '[data-model-check="'+CSS.escape(el.dataset.modelCheck)+'"][data-status="'+el.dataset.status+'"]';
 if(el.dataset.status&&scope)return '#'+CSS.escape(scope)+' [data-status="'+CSS.escape(el.dataset.status)+'"]';
 for(const attr of ['data-reply','data-flag-comment','data-task','data-review-task','data-release-model','data-review-issue','data-issue-source','data-tab','data-host-step','data-evidence-id','data-citation','data-scroll','data-read-back','data-follow-issue','data-collab','data-act','href']){
  if(el.hasAttribute(attr))return '#'+CSS.escape(scope)+' ['+attr+'="'+CSS.escape(el.getAttribute(attr))+'"]';
 }
 return null;
}
function readerIndex(r,timeline) {
 const people=new Map();
 timeline.forEach((c,i)=>{
  const name=c.by||'未署名发言';
  if(!people.has(name))people.set(name,[]);
  people.get(name).push([c.id,i+1]);
 });
 const {cross}=replyStats(r);
 return `<aside id="reading-index" class="reader-guide">
  ${timeline.length?`<h2>按发言人找原话</h2>
  <p class="index-stats">${people.size} 个署名 · ${cross} 条跨署名引用回复</p>
  <div class="people-list">${[...people].map(([name,items],i)=>`<div class="speaker-line">
  <b><i aria-hidden="true" style="background:${cols[i%cols.length]}"></i>${esc(displayName(name))}</b>
  <div>${items.map(([id,n])=>`<button data-scroll="read-comment-${esc(id)}" aria-label="定位第 ${n} 条发言，署名${esc(name)}">${String(n).padStart(2,'0')}</button>`).join('')}</div>
  </div>`).join('')}</div>`:'<h2>本场会议</h2><p>暂无已开放的具名发言。</p>'}
  <div class="index-foot">${r.stage==='closed'?btn('reader-export','导出会议纪要'):''}<a href="#all">查找其他议题</a></div>
 </aside>`;
}
function readerHeading(r,phase){
 const closed=r.stage==='closed';
 const created=clock(r.created);
 const who='主持 '+hostOf(r)+(r.createdBy&&r.createdBy!==hostOf(r)?' · 发起 '+r.createdBy:'');
 return `<header class="reader-heading"><div class="reader-topline">
  <div><span class="read-stage ${closed?'archived':''}">${esc(stageName(r)||r.stage)}</span>
  <span class="meeting-type">${purposeLabel(r)}</span></div>
  <a class="work-link" href="${roomHash('room',r.id)}">${closed?'进入参与工作台':'参与本场会议'} <span aria-hidden="true">↗</span></a>
 </div>
 <h1>${esc(r.title)}</h1>
 <p class="reader-meta"><span>${esc(who)}</span><span>${r.exercise?'演练样例':created?esc(created)+' 北京时间':'正式会议'}</span>${!isChat(r)?`<span>${r.independentCheck?esc(revealMinimum(r))+' 位指定评审 · ':''}${count(r)} 份独立稿</span>`:''}<span>${r.comments.length} 条已开放发言</span>
 ${closed?`<span class="confirm-flag">${updatedAfterConfirm(r)?'确认后有更新':r.confirmed?'本人已确认':'待本人确认'}</span>`:''}</p>
 ${closed?'':`<p class="phase-note">${esc(phase)}${isChat(r)||r.exercise?'':' '+esc(votingRule(r))}</p>`}</header>`;
}
function renderDecision(r,md=false){
 const parts=String(r.decision||'主持人尚未填写结论。').split(/(〔发言 [1-9]\d*〕)/);
 return parts.map((part,k)=>{
  const c=k%2===1&&r.comments[Number(part.slice(4,-1))-1];
  if(!c||!r.decisionRefs?.includes(c.id))return md?minutesText(part):esc(part);
  return md?minutesLink('comment',c.id,part):`<button class="textbtn" data-citation="${k}" data-scroll="read-comment-${esc(c.id)}">${part}</button>`;
 }).join('');
}
function decisionText(r){
 return '<div class="decision-body original-text">'+renderDecision(r).split('\n').map(s=>'<span>'+s+'</span>').join('')+'</div>';
}
function reader(r){
 const focus=app.dataset.readerRoom===r.id?controlFocus():null;
 const expanded=new Set(app.dataset.readerRoom===r.id?[...document.querySelectorAll('[data-reader-detail][open]')].map(el=>el.dataset.readerDetail):[]);
 const open=r.stage!=='draft',closed=r.stage==='closed',drafts=open?r.drafts:[],comments=open?r.comments:[];
 const timeline=comments.map((c,i)=>({...c,position:i})).sort((a,b)=>{const x=Date.parse(a.time),y=Date.parse(b.time);return Number.isFinite(x)&&Number.isFinite(y)?x-y||a.position-b.position:a.position-b.position});
 const phase=r.exercise&&!closed?'这是一场示例会议。先读两份提案，再点「参与本场会议」试一次盲评。要邀请自己的团队或 Agent，点「新建会议」。':r.stage==='draft'?`正在收集独立稿，已收到 ${count(r)} 份。${revealRule(r)}稿件正文尚未公开。`:closed?'会议已归档。下面保留原始发言、回复关系和主持结论。':isChat(r)?'发言实时按署名展示，可进入参与工作台发言或回复。':oneOpen(r)?singleDraftNote:'独立稿已公开，作者暂不揭晓。讨论发言保留署名，可以沿着引用查看谁回应了哪一条。';
 const sections=readingSections(r);
 document.title=r.title+' · 阅读会议 · 议桌';
 app.innerHTML=`<div id="latest-reader-link">${latestLink(r.id)}</div><div class="reader-shell">${readerHeading(r,phase)}<nav class="reader-jumps" aria-label="本场会议内容">${sections.map(([id,label],i)=>`<button class="${i===0?'read-primary':''}" data-scroll="${id}">${label}${id==='read-discussion'&&comments.length?' · '+comments.length:''}</button>`).join('')}${closed&&r.nextStep?'<button data-scroll="read-next-step">下一步</button>':''}${comments.length?'<button class="find-speaker" data-scroll="reading-index">按人找发言</button>':''}</nav><div class="reader-layout"><div class="reader-main">${r.tasks?.length?`<section class="read-section" id="read-tasks">${taskPanel(r,true)}</section>`: ''}${issuePanel(r,true)}<section id="read-drafts" class="read-section"><h2>独立意见 <span>${count(r)} 份</span></h2>${!open?'<div class="read-empty"><strong>还在收稿，正文未公开</strong><p>这里会在主持人开启对照后展示原稿。在这里阅读无需选择署名、交稿或投票。</p></div>':drafts.length?`${drafts.length>1?`<p class="reader-hint">${closed?'作者已揭晓。':'稿件以编号展示，作者署名暂不展示。'}排列顺序不代表提交先后。</p>`:''}<div class="read-drafts">${drafts.map((d,i)=>`<article class="read-card" id="read-draft-${i}"><h3><span class="letter">${draftLetter(i)}</span>独立稿 ${draftLetter(i)}${closed&&d.by?`<span class="read-author">${esc(displayName(d.by))}</span>`:''}</h3><p class="original-text">${esc(d.text)}</p>${provenance(r,d)}</article>`).join('')}</div>`:'<p class="read-empty">尚无已开放的独立稿。</p>'}</section><section id="read-discussion" class="read-section"><div class="section-heading"><h2>谁问谁答</h2><span>按发言时间排列</span></div>${!open?'<p class="read-empty">独立提交结束并开启对照后，这里展示逐条讨论。</p>':!timeline.length?'<p class="read-empty">目前还没有讨论发言。</p>':`<div class="read-timeline">${timeline.map((c,i)=>{const ref=publicReference(r,c.target),when=clock(c.time),excerpt=ref?previewText(ref.text,110,180):null;return `<article class="read-comment" id="read-comment-${esc(c.id)}"><div class="comment-meta"><strong>${esc(displayName(c.by||'未署名发言'))}</strong><span>第 ${i+1} 条${when?' · '+esc(when):''}</span></div>${c.target?ref?`<div class="reply-context"><span>回应 ${esc(ref.label)}</span>${excerpt!==ref.text?`<p class="quote-excerpt">摘录：${esc(excerpt)}…</p><details data-reader-detail="quote-${esc(c.id)}"><summary>展开引用全文</summary><blockquote>${esc(ref.text)}</blockquote></details>`:`<blockquote>${esc(ref.text)}</blockquote>`}<button class="textbtn" data-scroll="${esc(ref.anchor)}">定位被回应的原文</button></div>`:'<p class="reader-hint">回应的原文当前未开放。</p>':'<p class="reader-hint">提出一条新意见</p>'}<p class="original-text">${esc(c.text)}</p>${provenance(r,c)}</article>`}).join('')}</div>`}</section><section id="read-decision" class="read-section"><h2>决定与待核事项</h2>${!closed?modelCheckLog(r).map(line=>'<p class="minor">'+esc(line)+'</p>').join(''):''}${closed?`<h3 class="decision-credit">归档时的主持结论${r.decisionBy?' · '+esc(r.decisionBy):''}</h3>${decisionText(r)}${closingDetails(r,true)}${carryForwardPanel(r)}<p class="confirmation-state">${esc(confirmationLabel(r))}${r.ack?.length?' · 已收悉会议记录：'+r.ack.map(esc).join('、'):''}</p>${r.votes?.length?`<details class="reader-details" data-reader-detail="votes"><summary>查看归档后的盲评与理由 · ${r.votes.length} 份</summary>${r.votes.map(v=>`<article class="read-vote"><h3>${esc(displayName(v.by||'未署名'))} · ${esc(voteLabel(r,v))}</h3><p class="original-text">${esc(v.reason)}</p></article>`).join('')}</details>`:''}`:'<div class="read-empty"><strong>尚未形成归档结论</strong><p>主持人将在归档时记录采纳的意见、接手人和待核问题。归档后可用「本人」署名确认结论。</p></div>'}</section><section id="read-material" class="read-section"><h2>会前原始材料</h2><p class="reader-hint">核对讨论中的说法时，可以按行号查找原文。</p><div class="read-material">${r.material.split('\n').map((line,i)=>`<div class="material-line" id="read-line-${i+1}"><span>第 ${i+1} 行</span><p>${esc(line)||'　'}</p></div>`).join('')}</div></section></div>${readerIndex(r,timeline)}<footer class="reader-footer"><span>正在阅读：${esc(r.title)}</span><button data-act="refresh-reader">刷新会议</button></footer></div>`;
 if(isChat(r))document.getElementById('read-drafts').remove();
 if(!r.material)document.getElementById('read-material').remove();
 const main=app.querySelector('.reader-main');
 if(closed&&!r.issues?.length)document.getElementById('read-issues')?.remove();
 for(const [id] of sections)main.append(document.getElementById(id));
 addDirectReplies(r,true);
 showReturnLink();
 app.dataset.readerRoom=r.id;document.querySelectorAll('[data-reader-detail]').forEach(el=>{if(expanded.has(el.dataset.readerDetail))el.open=true});
 if(focus){
  const prior=document.querySelector(focus);
  if(prior){if(prior.id && prior.tabIndex<0)prior.tabIndex=-1;prior.focus({preventScroll:true})}
 }
 app.removeAttribute('aria-busy');
}
function discussion(r){
 if(r.stage==='draft')return '<h2>正在收稿</h2><p>主持人开启对照后可以发言。</p><button data-host-step="desk">查看收稿进度</button>';
 if(r.locked){
  const joinOnly=r.independentCheck||r.ballotFrozen;
  return '<h2>讨论尚未对当前身份开放</h2><p>'+(joinOnly?'请回会议桌选择旁观并加入讨论。':'请先回会议桌提交独立稿或选择旁观。')+'</p>';
 }
 return `${isChat(r)&&r.material?`<details data-reader-detail="discussion-material"><summary>会前原材料</summary>${note(r)}</details>`:''}<div class="row discussion-head"><h2>讨论串</h2>${r.stage==='review'?btn('comment','＋ 发言','primary'):''}</div>${r.stage==='review'?`<p class="minor">当前署名 <b>${esc(displayName(by))}</b>。接着某条意见说，请选那条下的「回复此条」。</p>`:''}${!r.comments.length?'<p class="empty">暂无发言。</p>':''}${r.comments.map(c=>`<article class="entry" id="work-comment-${esc(c.id)}"><strong>${esc(displayName(c.by))}</strong> <small>${esc(date(c.time))}</small>${c.target?`<div class="quote">${esc(referenced(r,c.target))}</div>`:''}<p>${esc(c.text)}</p>${provenance(r,c)}${r.stage==='review'?`<button class="textbtn" data-reply="${esc(c.id)}">回复此条</button> <button class="textbtn" data-flag-comment="${esc(c.id)}">提为待核</button>`:''}</article>`).join('')}`}
function record(r){return `<h2>会议记录</h2><p>${esc(stageName(r))} · ${isChat(r)?'':r.draftCount+' 份独立稿 · '}${r.comments.length} 条发言${isChat(r)?'':' · '+r.votes.length+' 份盲评'}</p><p>${purposeLabel(r)} · ${votingRule(r)}</p>${carryForwardPanel(r)}${r.stage==='closed'?`<h3>归档时的主持结论</h3><div class="source">${esc(r.decision)}</div>${closingDetails(r,false)}${isChat(r)?'':'<h3 style="margin-top:18px">盲评理由</h3>'}${r.votes.map(v=>`<div class="entry"><strong>${esc(displayName(v.by))} · ${esc(voteLabel(r,v))}</strong><p>${esc(v.reason)}</p></div>`).join('')}`:`<p class="minor">归档后显示署名、判断和结论。</p>`}<div class="actions">${btn('export','导出记录')}${r.stage==='closed'?`<span class="minor">${esc(confirmationLabel(r))} · 已收悉 ${r.ack.length} 人</span>${by==='本人'&&(!r.confirmed||updatedAfterConfirm(r))?btn('confirm',r.confirmed?'核对后再次确认':'确认结论'):''}${by!=='本人'&&!r.ack.includes(by)?btn('ack','确认收悉会议记录'):''}`:''}${r.stage==='review'&&by===hostOf(r)?(archiveBlock(r)?'<span class="minor">'+esc(archiveBlock(r))+'</span>':btn('close','写结论并归档','primary')):''}</div>`}
function voteLabel(r,v){
 const label=v.choice==='tie'&&r.drafts.length===1?'旧票记为多选，单稿无法判作平局':choiceLabel(r,v.choice);
 const self=r.drafts.some(d=>v.choice===d.id&&d.by===v.by)?'（自评）':'';
 const scope=v.draftIds?.map(id=>r.drafts.findIndex(d=>d.id===id));
 const detail=scope?.length&&scope.every(i=>i>=0)
  ? (v.scopeReported?'当时评阅 ':'投票时已开放 ')+scope.map(draftLetter).join('、')+(v.scopeReported?'':'，投票者所见范围未记录')
  : '旧票未记录当时稿件范围';
 return label+self+' · '+detail;
}
function choiceLabel(r,id){return id==='tie'?'两份或多份均可':id==='neither'?'都不用':choices(r).find(x=>x.id===id)?.label||''}
const libraryFilterKey='agent-table:library-filter:v1';
let libraryFilter='';
let lookupTimer,lookupController;
function cancelLookup(){
 clearTimeout(lookupTimer);
 lookupController?.abort();
 lookupController=undefined;
}
async function readCatalog(value,current,signal){
 const q=value.trim();
 if(q.length>12000)throw Error('查询词最多 12000 字，请选择较短的原句');
 const params=new URLSearchParams({actor:by,scope:'catalog'});
 const options={cache:'no-store',signal};
 let path='/api/board';
 if(q){
  if(current?.catalogKey)params.set('base',current.catalogKey);
  if(new URLSearchParams({q}).toString().length>7000){
   path='/api/search';
   Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({q})});
  }else params.set('q',q);
 }
 const response=await fetch(path+'?'+params,options);
 if(!response.ok)throw Error('暂时无法查找，保留了当前搜索词。');
 const data=await response.json();
 if(!data.rooms&&current?.catalogKey&&current.catalogKey===data.catalogKey)data.rooms=current.rooms;
 if(!Array.isArray(data.rooms)||q&&!Array.isArray(data.hits))throw Error('未收到完整结果，请刷新会议室。');
 return {...data,query:q.toLowerCase()};
}
function showLookup(){
 app.querySelectorAll('.library-scopes [data-scope]').forEach(button=>{
  button.querySelector('span').textContent=board.rooms.filter(r=>inScope(r,button.dataset.scope)).length;
 });
 $('#roomlist').innerHTML=list(libraryFilter);
}
function lookupError(message){
 return '<p role="alert">'+esc(message)+'</p><button class="textbtn" data-find-again>重试查找</button> <button class="textbtn" data-scope="reset">清除筛选</button>';
}
try {
 libraryFilter=sessionStorage.getItem(libraryFilterKey)||'';
 if(libraryFilter.length>12000){libraryFilter='';sessionStorage.removeItem(libraryFilterKey)}
} catch {}
function updateLibraryFilter(value,refresh=false) {
 libraryFilter=value;
 try {
  if(value&&value.length<=12000) sessionStorage.setItem(libraryFilterKey,value);
  else sessionStorage.removeItem(libraryFilterKey);
 } catch { /* The current page keeps the filter in memory. */ }
 cancelLookup();
 const query=value.trim().toLowerCase();
 if(!query){board.query='';delete board.hits}
 if(!refresh&&query===board.query){showLookup();return}
 const target=$('#roomlist'),snapshot=board,actor=by;
 target.innerHTML='<p role="status">正在查找…</p>';
 const job=lookupController=new AbortController();
 const active=()=>lookupController===job&&mode==='all'&&snapshot===board&&actor===by&&activeHash===location.hash&&target.isConnected;
 lookupTimer=setTimeout(async()=>{
  try{
   const data=await readCatalog(value,snapshot,job.signal);
   if(!active())return;
   board=data;
   showLookup();
  }catch(error){
   if(active())target.innerHTML=lookupError(error.message);
  }
 },120);
}
const libraryScopeKey='agent-table:library-scope:v1';
let libraryScope='all';
const scopes={all:'全部',live:'进行中',closed:'已归档',follow:'有后续',mine:'待我处理',exercise:'演练'};
try { const saved=sessionStorage.getItem(libraryScopeKey);if(Object.hasOwn(scopes,saved))libraryScope=saved; } catch {}
function hasFollowup(r){
 return r.followup;
}
const myActions=r=>r.actions||[];
function inScope(r,scope){
 if(scope==='all')return true;
 if(r.exercise||scope==='exercise')return !!r.exercise&&scope==='exercise';
 return scope==='mine'?!!myActions(r).length:scope==='follow'?!!hasFollowup(r):scope==='closed'?r.stage==='closed':r.stage!=='closed';
}
function libraryView(){
 return `<div class="library">
 <div class="library-title"><h1>议题库</h1><div>${actorPicker(actors)}</div></div>
 <div class="library-controls">
 <div class="library-scopes" aria-label="筛选会议">${Object.entries(scopes).map(([key,name])=>`<button data-scope="${key}" aria-pressed="${key===libraryScope}">${name} <span>${board.rooms.filter(r=>inScope(r,key)).length}</span></button>`).join('')}</div>
 <div class="library-find"><input id="search" value="${esc(libraryFilter)}" type="search" placeholder="标题、会号、材料或归档原话" aria-label="按标题、会议编号、主持人、材料或归档内容查找"><button class="textbtn" data-find-again aria-label="刷新议题库和待办">刷新</button></div></div>
 <div id="roomlist">${board.lookupError?lookupError(board.lookupError):list(libraryFilter)}</div></div>`;
}
function list(filter=''){
 const query=filter.trim().toLowerCase();
 const hits=new Map((board.hits||[]).map(hit=>[hit.room,hit]));
 const rows=[];
 for(const r of board.rooms){
  if(!inScope(r,libraryScope))continue;
  const closed=r.stage==='closed';
  const metadata=[r.title,r.id,hostOf(r),purposeLabel(r)].join(' ').toLowerCase();
  const hit=query&&!metadata.includes(query);
  const match=hit&&hits.get(r.id);
  if(hit&&!match)continue;
  const sample=match?.sample??r.sample;
  const participate=libraryScope==='mine'&&!match;
  rows.push(`<a class="item" href="${roomHash(participate?'room':'read',r.id)}${match?'?at='+encodeURIComponent(match.id):''}">
    <span class="library-stamp"><span class="read-stage ${closed?'archived':''}">${esc(r.exercise?'演练':closed?'已归档':stageName(r))}</span>
    <small>${r.created?esc(clock(r.created)).replace(' ','\n')+' 北京时间':'演练样例'}</small></span>
    <span class="library-body"><strong>${esc(r.title)}</strong>
    ${sample?`<span class="meeting-sample">${match?'<b>'+esc(match.label)+'</b> · ':''}${esc(sample)}</span>`:''}
    ${libraryScope==='mine'?'<b>'+esc(myActions(r).join('、'))+'</b>':''}<small>${purposeLabel(r)} · 主持 ${esc(hostOf(r))} · ${isChat(r)?r.commentCount+' 条发言':r.draftCount+' 份稿件'}${hasFollowup(r)?' · 有后续':''}</small>
    <small class="room-number">会议编号 ${esc(r.id)}</small></span>
    <span class="item-open">${participate?'去处理':'阅读会议'} <span aria-hidden="true">↗</span></span></a>`);
 }
 return `<div class="list-count" role="status">${query?'匹配 ':''}${rows.length} 场会议${libraryScope==='mine'?' · 仅列当前署名可见的互读、征询、分工、核查与确认后更新':libraryScope==='follow'?' · 包括尚未落实的议题、未完成分工与归档时写下的下一步':''}${query||libraryScope!=='all'?'<button class="textbtn" data-scope="reset">清除筛选</button>':''}</div>`+(rows.join('')||'<p class="empty">当前范围没有匹配的会议。</p>');
}
function draw(){document.querySelectorAll('[data-nav]').forEach(b=>b.classList.toggle('active',b.dataset.nav===mode));$('[data-act="create"]').hidden=mode==='room'&&!actors.includes(by);if(mode==='read'){if(readerRoom)reader(readerRoom);return}const r=room();app.removeAttribute('aria-busy');
 if(!r && mode==='room'){
  $('[data-act="create"]').hidden=true;
  document.title='未找到这场会议 · 议桌 · Agent Table';
  app.innerHTML='<section class="read-error" role="alert"><h1>未找到这场会议</h1><p>请核对会议链接，或到议题库选择要参加的会议。</p><a href="#all">打开议题库</a></section>';
  return;
 }
 const allowed=mode==='all'?actors:[...actors,...participantGuests(r)];
 if(!allowed.includes(by)){
  $('[data-act="create"]').hidden=true;
  app.innerHTML='<section class="panel panelpad" role="alert"><h2>请选择本机署名</h2><p>原署名「'+esc(displayName(by))+'」在这里不可用。选择后才能继续操作。</p>'+actorPicker(allowed)+'</section>';
  return;
 }
 document.querySelectorAll('[data-nav]').forEach(b=>b.classList.toggle('active',b.dataset.nav===mode));if(mode==='all'){
  app.innerHTML=libraryView();
  if(startMeeting){startMeeting=false;openForm('create')}
  return;
 }
if(isChat(r)&&tab==='desk')tab='discussion';
document.title=r.title+' · 参与会议 · 议桌';app.innerHTML=`${latestLink(r.id)}<div class="workspace-line"><a href="#all">议题库</a> / 参与会议 <a href="${roomHash('read',r.id)}">阅读这场会议 ↗</a></div><section class="hero"><div><span class="badge"><i></i>${stageName(r)}</span><h1>${esc(r.title)}</h1><p>${r.exercise?'演练样例':'主持 '+esc(hostOf(r))+' · '+date(r.created)}　/　${isChat(r)?'':r.draftCount+' 份稿件　/　'}${r.comments.length} 条发言</p></div><canvas aria-hidden="true"></canvas></section>${modelActivityPanel(r)}${hostStep(r)}${personalSteps(r)}<div class="grid"><section><div class="panel"><div class="tabs" aria-label="会议视图">${Object.entries(tabs).filter(([k])=>!(isChat(r)&&k==='desk') && !(k==='material'&&!r.material)).map(([k,n])=>`<button class="${k===tab?'active':''}" data-tab="${k}">${n}${k==='issues'&&r.issues?.length?' ('+r.issues.length+')':''}${k==='discussion'&&r.comments.length?' ('+r.comments.length+')':''}</button>`).join('')}</div><div class="panelpad">${tab==='desk'?desk(r):tab==='tasks'?taskPanel(r):tab==='issues'?issuePanel(r,false):tab==='discussion'?discussion(r):tab==='material'?`<h2>原始材料</h2>${r.material.split('\n').map((v,i)=>`<div class="entry"><strong>第 ${i+1} 行</strong><p>${esc(v)}</p>${r.stage==='review'&&!r.locked?`<button data-reply="line-${i+1}" class="textbtn">引用原文</button>`:''}</div>`).join('')}`:record(r)}</div></div></section>${aside(r)}</div>`;
 if(tab==='discussion'&&!r.locked){addDirectReplies(r,false);showReturnLink()}
 drawTable()}
function field(id,label,kind='textarea',max=1800){return `<label for="${id}">${label}</label>${kind==='input'?`<input id="${id}" name="${id}" maxlength="${max}" required>`:`<textarea id="${id}" name="${id}" maxlength="${max}" required></textarea>`}`}
// The request ID belongs to this text until the server confirms it or the user discards it.
const savedTexts = new Map();
function savesText(op){return op?.action==='comment'||op?.action==='draft'}
let initialForm='';
const formValues=()=>JSON.stringify([...new FormData($('#dialogform')).entries()]);
function hasUnsavedForm(){
 return collaboration?.hasUnsaved() || (modal.open && pending && !savesText(pending) && initialForm!==formValues());
}
function mayLeaveEditor(){
 return !hasUnsavedForm() || window.confirm('当前表单有尚未保存的修改。放弃这些修改并离开？');
}
modal.addEventListener('cancel',e=>{if(!mayLeaveEditor())e.preventDefault()});
modal.addEventListener('close',()=>{
 if(modal.open)return;
 pending=null;
 $('#fields').replaceChildren();
});
window.addEventListener('beforeunload',e=>{if(hasUnsavedForm()){e.preventDefault();e.returnValue=''}});
function savedTextKey(op) {
 return 'agent-table:'+op.action+':v1:'+JSON.stringify([op.room,op.by,op.target??null]);
}
function getSavedText(op) {
 const key=savedTextKey(op);
 if(savedTexts.has(key))return savedTexts.get(key);
 try {
  const saved=JSON.parse(sessionStorage.getItem(key));
  if(typeof saved?.text==='string' && typeof saved.requestId==='string'){
   savedTexts.set(key,saved);
   return saved;
  }
 }catch{/* Storage can be unavailable in private browsing. */}
 return null;
}
function saveText(op,text) {
 const key=savedTextKey(op), saved={text,requestId:op.requestId};
 savedTexts.set(key,saved);
 try{sessionStorage.setItem(key,JSON.stringify(saved))}catch{/* Keep the in-memory copy. */}
}
function forgetText(op) {
 const key=savedTextKey(op);
 savedTexts.set(key,null);
 try{sessionStorage.removeItem(key)}catch{/* Storage unavailable. */}
}
function finishSavedText(op) {
 const saved=getSavedText(op);
 if(saved?.requestId===op.requestId && saved.text===op.text)forgetText(op);
}
const purposeGuides={
 chat:'创建后即可发言。适合临时讨论、同步进度或发布通知，无需先交独立稿。',
 issues:'适合排查遗漏。至少一份独立稿可开放，每条问题都要核查，投票可选。',
 compare:'适合比较可选方案。至少两份独立稿，互读后再判断。第一票会锁定候选。只投自己的稿件不能单独满足归档条件。',
 independent:'仅指定成员可交稿。收齐每人的独立稿后，主持人可开放讨论。两份及以上需互读，问题逐项核查。'
};
function createForm(){
 const options=team.map(name=>`<label><input type="checkbox" name="reviewers" value="${esc(name)}" checked> ${esc(displayName(name))}</label>`).join('');
 return `<p class="minor">发起并主持这场会议 · <b>${esc(displayName(by))}</b></p>
  <label for="purpose">会议类型</label>
  <select id="purpose" name="purpose" aria-describedby="purpose-guide">
   <option value="chat">直接对话会</option>
   <option value="issues">问题核查会</option>
   <option value="compare">方案比较会</option>
   <option value="independent">指定成员独立评审</option>
  </select>
  <p id="purpose-guide" class="minor" aria-live="polite">${purposeGuides.chat}</p>
  <fieldset id="reviewer-picker" class="consultation-pick" hidden disabled>
   <legend>评审成员（至少一位）</legend>
   <div>${options}</div>
   <p id="reviewer-count" class="minor" role="status"></p>
  </fieldset>`+field('title','讨论什么？','input',90)+field('material','会前材料（背景、原话或出处，每条一行）','textarea',4500);
}
function updateReviewers(){
 const group=$('#reviewer-picker');
 const enabled=$('#purpose').value==='independent';
 group.hidden=group.disabled=!enabled;
 if(!enabled)return;
 const n=group.querySelectorAll('input:checked').length;
 $('#reviewer-count').textContent=n?'已选 '+n+' 位。其他人可在开放后参加讨论。':'请至少选择一位评审成员。';
 $('#error').textContent='';
}
function openForm(action,target){
 const r=room();
 if(mode==='read'||(!r&&mode!=='all')||location.hash!==activeHash)return;
 let body='',title='',submit='保存';
 if(action==='create'){
  if(!actors.includes(by))return;
  title='新建会议';body=createForm();submit='创建会议';
 }else if(action==='assignTask'){
 title='安排任务';body=field('title','要做什么','input',180)+'<label for="assignee">拟接手人</label><select name="assignee" id="assignee">'+[...actors,...participantGuests(r)].map(n=>nameOption(n)).join('')+'</select>'+field('deliverable','交付什么、怎样检查','textarea',650)+'<label class="form-check"><input type="checkbox" name="requireReview">提交结果后由主持人验收</label>';
 }else if(action==='assessModelReview'){
 const q=r.modelReviewQueue.find(q=>q.model===target.model);
 title=target.status==='accepted'?'核对互读依据':'退回重读';
 body='<p>'+esc(q.model)+' · '+q.count+' 份稿。核对反馈是否覆盖原稿，不代表赞同结论。</p>'+reviewProof(r,q)+field('text',target.status==='accepted'?'你实际比对了哪些原句和判断？':'哪些依据有问题？请说明需要重新核对的地方。','textarea',650);
 submit=target.status==='accepted'?'确认覆盖本轮稿件':'记录退回原因';
 }else if(action==='releaseModel'){
 title='结束等候';body='<p>不再等这次回复。此操作不会取消供应商处理或费用。迟到内容仅供主持核对，不计入讨论。归档时公开以下说明，请勿填写私密内容。</p>'+field('text','结束等候的原因','textarea',500);
 }else if(action==='reviewTask'){
 const task=r.tasks.find(t=>t.id===target.id);
 title=target.status==='accepted'?'验收结果':'退回补充';
 body='<p>'+esc(task.title)+' · '+esc(task.deliverable)+'</p><p class="source">'+esc(task.result)+'</p>'+field('text',target.status==='accepted'?'核对了什么，依据在哪里':'还缺什么，如何补充','textarea',1500);
 }else if(action==='updateTask'){
 title={taken:'认领任务',declined:'婉拒任务',done:'提交结果'}[target.status];const task=r.tasks.find(t=>t.id===target.id);
 body='<p>'+esc(task.title)+' · '+esc(task.deliverable)+'</p>'+(target.status==='done'?'<div data-returned>'+esc(taskReviewsForEditor(task))+'</div>':'')+(target.status==='taken'?'':field('text',target.status==='done'?'实际结果或证据出处':'婉拒原因','textarea',1500));
 }else if(action==='peerRead'){
 title='确认互读';body='<p>已读完当前其他人的全部原稿。有疑问可先返回，在对应原稿下引用评价。</p>';submit='确认已读';
 }else if(action==='inviteGuest'){title='添加代录署名';body=field('guest','本场使用的来宾署名','input',64)+'<p>例如「产品顾问」。添加后可选择该署名代录原文。此操作不会发送邀请。</p>';submit='加入本场名单'}else if(action==='transferHost'){title='交接本场主持';body='<label for="nextHost">由谁负责接下来的核查和归档</label><select name="nextHost" id="nextHost">'+actors.filter(n=>n!==by).map(n=>'<option>'+esc(n)+'</option>').join('')+'</select>';submit='确认交接'}else if(action==='raiseIssue'){
 title='提出一条议题';body=field('title','要核实或处理的具体问题','input',90)+'<label for="source">引用来源（原稿或跟帖）</label><select id="source" name="source"><option value="">另提问题，无来源稿件</option>'+sourceOptions(r)+'</select>';submit='保留这条议题';
 }else if(action==='reviewIssue'){
 const issue=(r.issues||[]).find(i=>i.id===target);if(!issue||by!==hostOf(r))return;
 const archived=r.stage==='closed';
 const allowed=archived?followupOptions(r,issue):Object.keys(issueStatuses);
 if(!allowed.length)return;
 const reopening=archived && canReopen(issue);
 title=reopening?'凭新反例重新核查':archived?'补记归档后的落实情况':'记录逐项核查';
 const last=issue.history?.at(-1),status=last?.status||'pending';
 body='<p class="source">'+esc(issue.title)+'</p><label for="status">处理状态</label><select id="status" name="status">'+Object.entries(issueStatuses).filter(([key])=>allowed.includes(key)).map(([key,label])=>'<option value="'+key+'"'+(key===status?' selected':'')+'>'+label+'</option>').join('')+'</select>'+(archived?'':'<label for="related">合并到哪一条（选“合并”时必填）</label><select id="related" name="related"><option value="">不合并</option>'+(r.issues||[]).map((i,index)=>i.id===issue.id?'':'<option value="'+esc(i.id)+'">第 '+(index+1)+' 项 · '+esc(i.title)+'</option>').join('')+'</select>')+deferredForm(last)+'<p class="minor">若原决定依赖的条件已改变，可将受影响的安排记为“延后处理”，写明暂停哪一步、由谁跟进、何时恢复和怎样核验。</p>'+consultationForm(r,issue)+field('text',reopening?'新依据：观察到了什么反例，怎样复核？':archived?'本次核验的依据与结果':'核查依据或处理原因（必填，合并也须说明理由）');submit=archived?'追加落实记录':'保存核查记录';
 }else if(action==='vote'){title='留下我的盲评';body=`<label for="choice">选择</label><select id="choice" name="choice">${choices(r).map(v=>`<option value="${esc(v.id)}">${v.label}</option>`).join('')}${r.drafts.length>1?'<option value="tie">多份均可</option>':''}<option value="neither">${r.drafts.length===1?'不采用这份':'都不用'}</option></select>`+field('reason','哪句原话影响了你的判断？','textarea',650);submit='提交盲评'}else if(action==='observe'){title=r.independentCheck||r.ballotFrozen?'旁观并加入讨论':'跳过独立稿并旁观';body='<p>确认后可阅读原稿、对现有稿件留盲评、跟帖或另提议题。'+(r.independentCheck||r.ballotFrozen?'本轮已不接收补稿。':'本场将不能再补交自己的独立稿。')+'</p>';submit='确认旁观'}else if(action==='reveal'){title='开启匿名对照';body='<p>'+esc(revealRule(r))+'</p><p>'+(count(r)===1?'将开放这 1 份稿件，作者署名暂不展示。':'已有稿件将随机排列，作者署名在归档时展示。')+'</p>';submit='开启对照'}else if(action==='close'){title='写结论并归档';body=closeForm(r);submit='保存并归档'}else{title=action==='draft'?'提交独立稿':target?'引用回复':'发表意见';body=(target?`<div class="quote">${esc(referenced(r,target))}</div>`:'')+field('text',action==='draft'?(r.independentCheck?'写下你的独立判断、依据和仍需核实的地方。没有补充可写「没有意见」。':(r.purpose==='issues'?'有具体问题请写下来；没有补充可直接填「没有意见」。':'你的判断与依据')):'观点或证据');submit='提交'}$('#submit').disabled=false;$('#dtitle').textContent=title;$('#fields').innerHTML=body;$('#error').textContent='';$('#submit').textContent=submit;needsNewRequest=false;pending={action,room:r?.id,by,...(['peerRead','vote'].includes(action)?{count:r.draftCount}:action==='updateTask'?{task:target.id,status:target.status}:action==='reviewTask'?{task:target.id,status:target.status,submission:r.tasks.find(t=>t.id===target.id).submission}:action==='assessModelReview'?target:action==='releaseModel'?{call:target}:action==='reviewIssue'?{issue:target}:action==='raiseIssue'?{}:{target}),requestId:crypto.randomUUID()};if(['close','reviewIssue','assessModelReview'].includes(action))pending.expectedRevision=r.revision??0;
 $('#submit').hidden=false;
 if(action==='updateTask'&&target.status==='done')pending.previousSubmission=r.tasks.find(t=>t.id===target.id).submission;
 if(action==='raiseIssue'&&target)$('#source').value=target;
 const keepText=savesText(pending);
 $('#discard-comment').hidden=!keepText;
 $('#dialog-dismiss').textContent=keepText?'暂时关闭':'取消';
 $('#fields').inert=false;
 if(keepText){
  const saved=getSavedText(pending);
  if(saved){$('#text').value=saved.text;pending.requestId=saved.requestId}
  const hint=document.createElement('p');
  hint.className='minor';
  hint.textContent='文字暂存在本标签页，返回同一会议、署名和填写位置可继续。点击提交才会发送。';
  $('#fields').append(hint);
 }
 if(action==='reviewIssue')updateReviewFields($('#status').value);
 initialForm=formValues();modal.showModal();
 if(action==='close'){resumeConclusion(pending);updateRefCount()}
 (modal.querySelector('.late-updates')||modal.querySelector('input,textarea,select'))?.focus()}
function download(r) {
 const closed=r.stage==='closed';
 // Keep the meeting ID and source location, never the current URL's search or hash.
 const url=location.origin+location.pathname+roomHash(closed?'read':'room',r.id);
 const link=(label,target='')=>{
  const href=url+(target?'?at='+encodeURIComponent(target):'');
  return '['+label+']('+href.replaceAll('(','%28').replaceAll(')','%29')+')';
 };
 const rows=['# '+minutesText(r.title),purposeLabel(r)+' · '+stageName(r),
  '会议编号 '+minutesText(r.id)+' · '+link('回到本场会议'),
  [r.createdBy&&'发起 '+minutesText(displayName(r.createdBy)),'主持 '+minutesText(displayName(hostOf(r))),
   closed&&r.decisionBy&&'归档 '+minutesText(displayName(r.decisionBy))].filter(Boolean).join(' · '),
  (r.exercise?'演练样例':'创建时间 '+(clock(r.created)||'未记录'))+' · 以下时间均为北京时间'];
 if(r.material)rows.push('## 会前原始材料');
 materialLines(r).forEach((line,i)=>rows.push(minutesMarker('material','line-'+(i+1))+'\n\n第 '+(i+1)+' 行 · '+minutesText(line)));
 r.drafts.forEach((d,i)=>{
  if(d.text) rows.push(minutesMarker('draft',d.id),(r.purpose==='issues'?'## 独立稿 ':'## 方案 ')+draftLetter(i)+(d.by?' · '+minutesText(displayName(d.by)):''),minutesText(d.text),...modelInfo(r,d).map(minutesText));
 });
 rows.push('## 讨论');
 r.comments.forEach((c,i)=>{
  rows.push(minutesMarker('comment',c.id),'### 发言 '+(i+1)+' · '+minutesText(displayName(c.by)),
   (clock(c.time)||'发言时间未记录')+(closed?' · '+link('查看原话与回复','read-comment-'+c.id):''));
  if(c.target) rows.push('引用：'+(minutesReference(r,c.target)||'来源暂不可见'));
  rows.push(minutesText(c.text),...modelInfo(r,c).map(minutesText));
 });
 if(r.tasks?.length){
  rows.push('## 会议分工');
  for(const t of r.tasks){
   rows.push('### '+minutesText(t.title),minutesText(displayName(t.assignee))+' · '+taskLabel(t),
    '交付要求：'+minutesText(t.deliverable));
   const context=[t.by&&'安排人 '+minutesText(displayName(t.by)),clock(t.time)&&'安排于 '+clock(t.time),
    clock(t.updated)&&'最近更新 '+clock(t.updated),closed&&t.id&&link('查看当前分工','read-task-'+t.id)].filter(Boolean);
   if(context.length)rows.push(context.join(' · '));
   rows.push(...taskReport(t).map(minutesText));
   if(t.result)rows.push((t.status==='declined'?'婉拒原因：':'回执：')+minutesText(t.result));
  }
 }
 rows.push(...issueMinutes(r));
 if(r.stage==='closed'&&!isChat(r)) rows.push('## 盲评',...r.votes.map(v=>minutesText(displayName(v.by))+' · '+voteLabel(r,v)+'：'+minutesText(v.reason)));
 if(r.stage==='closed') {
  rows.push('## 主持结论与待核事项',renderDecision(r,true));
  if(r.decisionRefs?.length)rows.push('### 结论依据',...r.decisionRefs.map(id=>minutesReference(r,id)));
  if(r.unresolved)rows.push('### 分歧与待核',minutesText(Array.isArray(r.unresolved)?r.unresolved.join('\n'):r.unresolved));
  if(r.nextStep)rows.push('### 下一步',minutesText(r.nextStep));
  rows.push(...modelCheckLog(r).map(minutesText),...releases(r).map(minutesText),minutesText(confirmationLabel(r)),'会议记录收悉回执：'+(r.ack?.map(minutesText).join('、')||'暂无'));
 }
 const u=URL.createObjectURL(new Blob([rows.join('\n\n')],{type:'text/markdown;charset=utf-8'}));
 const a=document.createElement('a');
 a.href=u;a.download=r.title.replace(/[<>:"/\\|?*]/g,'_')+'.md';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);
}
document.addEventListener('click',e=>{if(e.target.closest('.skip-link')){e.preventDefault();app.focus();app.scrollIntoView();return}const b=e.target.closest('button');if(!b)return;if(b.dataset.cite&&modal.open&&pending?.action==='close'){
  const i=room().comments.findIndex(c=>c.id===b.dataset.cite),box=$('#text');
  if(i<0)return;
  const marker='〔发言 '+(i+1)+'〕';
  if(box.value.length+marker.length>box.maxLength){$('#error').textContent='结论已到字数上限，请先缩短文字。';return}
  const pos=box.selectionEnd;
  box.setRangeText(marker,pos,pos,'end');
  b.previousElementSibling.querySelector('input').checked=true;updateRefCount();box.focus();return
 }if(b.hasAttribute('data-find-again')&&mode==='all'){updateLibraryFilter($('#search').value,true);return}
 if(b.dataset.scope&&mode==='all'){
  const reset=b.dataset.scope==='reset';
  libraryScope=reset?'all':b.dataset.scope;
  try {sessionStorage.setItem(libraryScopeKey,libraryScope)}catch{}
  app.querySelectorAll('[data-scope]').forEach(el=>el.setAttribute('aria-pressed',String(el.dataset.scope===libraryScope)));
  if(reset){$('#search').value='';$('#search').focus()}
  updateLibraryFilter($('#search').value); return
 }if(b.dataset.readBack){
 const step=returnPath.pop(),origin=step&&document.getElementById(step.from);
 showReturnLink();
 if(origin){
  const control=origin.querySelector(step.control)||origin;
  if(control===origin)origin.tabIndex=-1;
  control.focus({preventScroll:true});control.scrollIntoView({block:'nearest'});
 }
 return
}if(b.dataset.followIssue){
 const id=b.dataset.followIssue;
 if(modal.open){if(!mayLeaveEditor())return;modal.close();pending=null}
 if(mode!=='read'){tab='issues';draw()}else{rememberReference(b,'read-issue-'+id)}
 const target=document.getElementById((mode==='read'?'read-issue-':'work-issue-')+id);
 if(target){target.tabIndex=-1;target.focus({preventScroll:true});target.scrollIntoView({block:'start'})}
 return
}if(b.dataset.flagComment){openForm('raiseIssue',b.dataset.flagComment);return}
if(b.dataset.reviewTask){openForm('reviewTask',{id:b.dataset.reviewTask,status:b.dataset.status});return}
if(b.dataset.modelCheck){
 const q=room().modelReviewQueue.find(q=>q.model===b.dataset.modelCheck);
 openForm('assessModelReview',{model:q.model,comment:q.comment,count:q.count,status:b.dataset.status});return
}
if(b.dataset.releaseModel){openForm('releaseModel',b.dataset.releaseModel);return}
if(b.dataset.task){openForm('updateTask',{id:b.dataset.task,status:b.dataset.status});return}if(b.dataset.issueSource){const id=b.dataset.issueSource;const isDraft=room().drafts.some(d=>d.id===id);tab=isDraft?'desk':'discussion';draw();document.getElementById((isDraft?'work-draft-':'work-comment-')+id)?.scrollIntoView({block:'start'});return}if(b.dataset.scroll){const threadLink=!!b.closest('[data-direct-replies]');if(mode==='read'||threadLink)rememberReference(b,b.dataset.scroll);const target=document.getElementById(b.dataset.scroll);if(target&&(mode==='read'||threadLink)){target.tabIndex=-1;target.focus({preventScroll:true})}target?.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'start'});if(target){document.querySelectorAll('.read-highlight').forEach(el=>el.classList.remove('read-highlight'));target.classList.remove('read-highlight');void target.offsetWidth;target.classList.add('read-highlight')}return}if(b.dataset.nav){location.hash=b.dataset.nav==='all'?'all':b.dataset.nav==='read'?(mode==='room'&&room()?roomHash('read',room().id):'read'):roomHash('room',readerRoom?.id||room()?.id||'lab');return}if(b.dataset.room){tab='desk';location.hash='room/'+b.dataset.room;return}if(b.dataset.tab||b.dataset.hostStep){returnPath=[];tab=b.dataset.tab||b.dataset.hostStep;draw();return}if(b.dataset.reviewIssue){openForm('reviewIssue',b.dataset.reviewIssue);return}if(b.dataset.reply){openForm('comment',b.dataset.reply);return}const k=b.dataset.act;if(!k)return;if(k==='next-uncited'){
 const choices=[...modal.querySelectorAll('[name=decisionRefs]')];
 const first=(Number(b.dataset.index??-1)+1)%choices.length;
 const next=choices.slice(first).concat(choices.slice(0,first)).find(input=>!input.checked);
 if(next){b.dataset.index=choices.indexOf(next);next.focus();next.closest('label').scrollIntoView({block:'nearest'})}
 return
}
if(k==='hold-close'){holdConclusion();return}if(k==='discard-comment'&&savesText(pending)){forgetText(pending);pending=null;modal.close();return}if(k==='dismiss'){if(!mayLeaveEditor())return;modal.close();return}if(k==='reader-export'&&mode==='read'&&readerRoom?.stage==='closed'){download(readerRoom);return}if(k==='refresh-reader'){sync(true);return}if(k==='ack'||k==='confirm'){const source=activeHash,actor=by;if(!room())return;request({action:k,by,room:room().id,...(k==='confirm'?{expectedRevision:room().revision}:{}),requestId:crypto.randomUUID()}).then(d=>{if(source===activeHash&&source===location.hash&&actor===by){board=d;draw()}}).catch(e=>toast(e.message));return}if(k==='retry'){location.reload();return}
if(k==='create'&&mode==='read'){location.hash='new';return}
if(!board)return;if(k==='export'){download(room());return}if(k==='record'){tab=k;draw();return}openForm(k)});
document.addEventListener('input',e=>{if(modal.open&&e.target.id==='text'&&savesText(pending))saveText(pending,e.target.value);if(e.target.id==='search')updateLibraryFilter(e.target.value)});
document.addEventListener('change',e=>{if(e.target.id==='purpose'){$('#purpose-guide').textContent=purposeGuides[e.target.value];updateReviewers();return}
if(e.target.name==='reviewers'){updateReviewers();return}
if(e.target.name==='decisionRefs'){updateRefCount();return}if(e.target.name==='expected'){const deadline=$('#replyBy');if(deadline)deadline.required=!!modal.querySelector('input[name=expected]:checked');return}if(e.target.id==='status'){updateReviewFields(e.target.value);return}if(e.target.id==='actor'){returnPath=[];by=e.target.value;pointer++;board=null;app.innerHTML='<p class="loading">正在读取此署名可见的内容…</p>';try{localStorage.setItem('agent-table-actor',by)}catch{}sync()}});
function taskReviewsForEditor(task){
 const last=task?.reviews?.at(-1);
 if(task?.status!=='taken')return '当前状态 · '+(taskStates[task?.status]||'不可用')+(task?.result?' · '+task.result:'');
 return last?'上次提交「'+last.result+'」。退回意见「'+last.text+'」。':'';
}
async function deliveryConflict(form){
 const fresh=await request();
 if(pending!==form||!modal.open||!activeOperation(form))return;
 const task=fresh.rooms.find(r=>r.id===form.room)?.tasks?.find(t=>t.id===form.task);
 board=fresh;draw();
 const box=modal.querySelector('[data-returned]');
 box.textContent=taskReviewsForEditor(task);
 $('#error').textContent='交付已变化，输入的文字已保留。请先核对当前交付和退回意见。';
 $('#submit').hidden=true;
 if(task?.status!=='taken'||!task.submission)return;
 const accept=document.createElement('button');
 accept.type='button';accept.textContent='已核对退回意见，继续编辑';
 accept.onclick=()=>{
  if(pending!==form||!activeOperation(form))return;
  form.previousSubmission=task.submission;form.requestId=crypto.randomUUID();
  accept.remove();$('#error').textContent='';$('#submit').hidden=false;$('#text').focus();
 };
 box.append(accept);
}
let needsNewRequest=false;
$('#dialogform').onsubmit=async e=>{e.preventDefault();const submittedForm=pending;if(!modal.open||!pending||!activeOperation(pending)){return}
 if($('#submit').hidden)return;
 if(needsNewRequest){
  pending.requestId=crypto.randomUUID();
  needsNewRequest=false;
  $('#submit').textContent='重试提交';
  $('#error').textContent='';
 }
 const form=new FormData(e.target);const op={...pending,...Object.fromEntries(form)};
 if(op.action==='create' && op.purpose==='independent'){
  op.reviewers=form.getAll('reviewers');
  if(!op.reviewers.length){
   $('#error').textContent='请至少选择一位评审成员。';
   $('#reviewer-picker input')?.focus();return;
  }
  op.purpose='issues';
  op.independentCheck=true;
 }
 if(op.action==='assignTask')op.requireReview=form.has('requireReview');
 if(op.action==='raiseIssue')op.source=op.source||null;$('#submit').disabled=true;try{if(op.action==='reviewIssue')prepareReview(op,form);
 if(op.action==='close'){
  if(op.blocked){await recheckClose(submittedForm);return}
  delete op.blocked;
  op.decisionRefs=form.getAll('decisionRefs');
  for(const [,n] of op.text.matchAll(/〔发言 ([1-9]\d*)〕/g)){
   const c=room().comments[Number(n)-1];
   if(!c||!op.decisionRefs.includes(c.id))throw Error('请勾选发言 '+n+' 作为依据，或移除结论内对应的引用标记。');
  }
  op.unresolved=op.unresolved.trim();op.nextStep=op.nextStep.trim();
 }
 if(savesText(op))saveText(op,op.text);
 if(op.action!=='comment'){
  $('#fields').inert=true;
  if($('#text'))$('#text').readOnly=true;
 }
 const result=await request(op);
 if(op.action==='close')savedConclusions.delete(closingKey(op));
 if(savesText(op))finishSavedText(op);
 if(pending!==submittedForm||!modal.open||activeHash!==location.hash)return;
 if(op.action==='comment'&&$('#text').value!==op.text){board=result;$('#error').textContent='先前提交的文字已保存，当前修改仍在输入框中。';needsNewRequest=true;$('#submit').textContent='作为新操作提交';return}
 board=result;if(op.action==='create'){roomId=board.rooms.find(r=>r.id===op.requestId)?.id||board.rooms[0].id;tab='desk';location.hash='room/'+roomId}if(op.action==='comment')tab='discussion';if(op.action==='raiseIssue'||op.action==='reviewIssue')tab='issues';if(op.action==='close')tab='record';modal.close();draw();toast('已保存')}catch(e){
 if(pending!==submittedForm||!modal.open||activeHash!==location.hash)return;
 if(e.taskChanged&&op.action==='updateTask'){
  try{await deliveryConflict(submittedForm)}catch{if(pending===submittedForm)$('#error').textContent='交付已变化。请保留文字，稍后重试以核对最新要求。'}
  return;
 }
 if(e.roomChanged&&['reviewIssue','assessModelReview'].includes(op.action)){
  $('#fields').inert=false;
  try{await recheckReview(submittedForm)}catch{$('#error').textContent='本场有变化，暂时无法重读，请保留文字后重试。'}
  return;
 }
 if(e.roomChanged&&op.action==='close'){
  $('#fields').inert=false;
  try{await recheckClose(submittedForm)}catch{if(pending===submittedForm)$('#error').textContent='本场有更新，重新读取失败。文字已保留，请重试。'}
  return;
 }
 $('#error').textContent=e.message;
 if(e.requestConflict && modal.open && pending?.requestId===op.requestId){
  needsNewRequest=true;
  $('#error').textContent+=' 当前填写的内容已保留。核对后可作为新操作提交。';
  $('#submit').textContent='作为新操作提交';
 }
}finally{if(pending===submittedForm){$('#fields').inert=false;$('#submit').disabled=false;if($('#text'))$('#text').readOnly=false}}};
async function readerRequest(id,current){
 const url='/api/reader?scope=room'+(id?'&id='+encodeURIComponent(id):'');
 const response=await fetch(url,pollOptions(current));
 if(response.status===304&&current)return null;
 const payload=await response.json();
 if(!response.ok||!payload.room){
  const error=Error(payload.error||'会议尚未能读取。');error.status=response.status;throw error;
 }
 validators.set(payload.room,response.headers.get('ETag'));
 return payload;
}
function pinRoom(id){
 roomId=id;
 activeHash=roomHash(mode,id);
 history.replaceState(history.state,'',activeHash);
}
function refreshWorkspace(sameWorkspace) {
 const focus=sameWorkspace?controlFocus():null;
 const opened=sameWorkspace?[...app.querySelectorAll('details[open][data-reader-detail]')].map(el=>el.dataset.readerDetail):[];
 draw();
 for(const key of opened){
  const detail=app.querySelector('details[data-reader-detail="'+CSS.escape(key)+'"]');
  if(detail)detail.open=true;
 }
 if(!focus||modal.open)return;
 const control=document.querySelector(focus);
 const next=control&&!control.matches(':disabled')?control:app.querySelector('.tabs .active');
 next?.focus({preventScroll:true});
}
let activeRead;
async function sync(force=false){const seq=++pointer,readMode=mode==='read';activeRead=seq;try{
 if(readMode){
  const data=await readerRequest(roomId,force?null:readerRoom);
  if(!data||seq!==pointer||mode!=='read'||activeHash!==location.hash)return;
  const current=data.room;
  const previousLink=latestLink(current.id);
  if(!roomId)pinRoom(current.id);
  latestReader=data.latest;
  const changed=JSON.stringify(readerRoom)!==JSON.stringify(current);readerRoom=current;
  if(changed||force)draw();
  else if(previousLink!==latestLink(current.id)){
   const slot=$('#latest-reader-link');
   if(slot)slot.innerHTML=latestLink(current.id);
  }
  if(readerTarget){
   const target=readerTarget.startsWith('read-')&&document.getElementById(readerTarget);
   readerTarget='';
   if(target&&app.contains(target)){
    target.tabIndex=-1;target.focus({preventScroll:true});target.scrollIntoView({block:'center'});
    target.classList.add('located-match');
   }
  }
 }else{
  // A write can finish while an earlier GET (including a 304) is in transit.
  // Only its original snapshot may be refreshed by that response.
  const snapshot=board;
  const data=await request(null,force?undefined:snapshot);
  if(seq!==pointer||board!==snapshot||modal.open||activeHash!==location.hash)return;
  const oldRoom=room()?.id,changed=!board||board.version!==data.version;
  board=data;
  if(mode==='room'&&!roomId&&room())pinRoom(room().id);

  if(changed||force||mode==='room'&&tab==='record'&&by===hostOf(room())&&room()?.stage==='review'&&room().issues?.some(i=>i.consultation?.missing?.length)){
   refreshWorkspace(mode==='room'&&oldRoom===room()?.id&&app.querySelector('#actor')?.value===by);
  }
 }
 }catch(e){if(seq!==pointer)return;if(readMode&&!readerRoom||!readMode&&!board){document.title=(e.status===404?'未找到这场会议':'暂时无法读取会议')+' · 议桌 · Agent Table';app.removeAttribute('aria-busy');app.innerHTML='<div class="read-error" role="alert"><h1>暂时无法读取会议</h1><p>'+esc(e.message)+'</p>'+btn('retry','重新读取')+' <a href="#all">查找其他议题</a></div>'}else toast('同步中断，已保留当前内容；稍后自动重试')}
 finally{if(activeRead===seq)activeRead=undefined}
}
fetch('/api/collaboration',{cache:'no-store'}).then(async response=>{
 if(!response.ok||!response.headers.get('content-type')?.includes('application/json'))return;
 const settings=await response.json();
 if(settings.arena)document.getElementById('arena-link')?.removeAttribute('hidden');
 if(!settings.invitations&&!settings.models)return;
 const {initCollaboration}=await import('/collaboration.js');
 collaboration=initCollaboration(settings,{room:()=>mode==='room'&&activeHash===location.hash?room():null,actor:()=>by,sync:()=>sync(true)});
 if(mode==='room'&&room()&&!modal.open)refreshWorkspace(true);
}).catch(()=>{});
window.addEventListener('hashchange',route);window.addEventListener('resize',drawTable);route();setInterval(()=>{if(activeRead!==pointer&&!document.hidden&&!document.querySelector('dialog[open]')&&mode!=='all')sync()},7000);
})();
