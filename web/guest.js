const displayName=value=>String(value??'').replace(/ {2,}/g,s=>'␠'.repeat(s.length));
const root = document.querySelector('#guest-room'), feedback = document.querySelector('#guest-feedback');
const token = location.hash.slice(1);
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const attr = (key,value) => ` ${key}="${escape(value)}"`;
const issueStatus = {pending:'待核查', checking:'核查中', accepted:'待落实', deferred:'延后', declined:'未采纳', merged:'已合并', fixed:'已修复', verified:'已核实'};
const taskStatus = {offered:'待认领', taken:'已认领', declined:'已婉拒', done:'已回报',submitted:'待主持验收',accepted:'已验收'};
let view, signature, action, retry, busy = false, sequence = 0, offeredView, tag;
let denied=false, reading;
const offlineNotice='暂时无法连接会议，稍后会自动重试。';
let draftScope, retained = {}, canPersist = false;
function loadDrafts(next) {
  const key = next.inviteId ? 'agent-table:guest-drafts:v1:'+JSON.stringify([next.room.id,next.actor,next.inviteId]) : null;
  if (key===draftScope) return;
  draftScope=key; retained={};canPersist=false;
  if (!key) return;
  try {
    const saved=JSON.parse(sessionStorage.getItem(key)||'{}');
    if(saved && typeof saved==='object' && !Array.isArray(saved)) retained=saved;
    canPersist=true;
  } catch {}
}
function persist() {
  if(!draftScope)return;
  try {
    if(Object.keys(retained).length)sessionStorage.setItem(draftScope,JSON.stringify(retained));
    else sessionStorage.removeItem(draftScope);
    canPersist=true;
  } catch {canPersist=false}
}
const recoverable = op => op?.action==='draft' || op?.action==='comment';
const draftKey = op => JSON.stringify([op.action,op.target || null]);
function remember(form) {
  if(!recoverable(action)||!form)return;
  const key=draftKey(action), text=form.elements.text.value;
  if(text || retry)retained[key]={op:{...action},text,retry};
  else delete retained[key];
  persist();
}
function forget(op) {
  if(recoverable(op)){delete retained[draftKey(op)];persist()}
}
const status = value => {feedback.textContent = value};
const summary = value => Array.from(String(value || '')).slice(0,55).join('');
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n=>n.toString(16).padStart(2,'0')).join('');
const btn = (op,label,extra={}) => `<button type="button" data-op="${op}"${Object.entries(extra).map(([k,v])=>attr('data-'+k,v)).join('')}>${escape(label)}</button>`;
function labels(r) {
  return new Map([...r.material.split('\n').map((s,i)=>['line-'+(i+1),'材料 '+(i+1)+' · '+summary(s)]),
    ...r.drafts.map((s,i)=>[s.id,'原稿 '+(i+1)+' · '+summary(s.text)]),
    ...r.comments.map((s,i)=>[s.id,'发言 '+(i+1)+' · '+displayName(s.by)+' · '+summary(s.text)]), ...(r.issues || []).map(s=>[s.id,'议题 · '+s.title])]);
}
const when = time => time ? new Date(time).toLocaleString('zh-CN', {hour12:false,timeZone:'Asia/Shanghai'})+'（北京时间）' : '';
async function request(data,readSequence) {
  if(location.hash.slice(1)!==token)throw Error('邀请已切换，请重新进入。');
  if(data)tag=null;
  const response = await fetch('/api/guest/session',{method:data?'POST':'GET',cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',
    headers:{Authorization:'Bearer '+token,...(data?{'Content-Type':'application/json'}:tag?{'If-None-Match':tag}:{})},...(data?{body:JSON.stringify(data)}:{signal:AbortSignal.timeout(20000)})});
  if (!data&&response.status===304&&tag)return null;
  const result = await response.json();
  if (!response.ok) throw Object.assign(Error(result.error || '未能访问这场会议。'),{status:response.status,code:result.code});
  if (!data&&sequence===readSequence)tag=response.headers.get('ETag');
  return result;
}
function article(title, text, control='') {
  return `<article class="entry"><strong>${escape(title)}</strong><p>${escape(text)}</p>${control}</article>`;
}
function modelDetails(message){
 const s=message.modelSource,m=message.modelRecord;
 if(!s)return message.incomplete?'<p>该稿可能不完整，需核对原始内容。</p>':'';
 const lines=[s.provider+' / '+s.model];
 if(m){
  if(m.warning)lines.push(m.warning);
  if(m.question)lines.push('公开提问 · '+m.question);
  lines.push('返回状态 · '+m.finish+(m.clipped?' · 展示已截断':''));
  if(m.review)lines.push(m.review==='covered'?'旧版互读记录':m.review==='ready'?'本批引文匹配，是否通过请看主持记录':'互读证据不足');
  for(const row of m.evidence||[])lines.push('「'+row.quote+'」'+row.point);
 }
 return '<details class="model-info"><summary>模型来源</summary>'+lines.map(l=>'<p>'+escape(l)+'</p>').join('')+'</details>';
}
function render(next) {
  view = next; offeredView = null; signature = JSON.stringify(next);
  loadDrafts(next);
  const r = next.room, by = next.actor, chat = r.purpose === 'chat', talking = r.stage === 'review' && !r.locked;
  const refs = labels(r);
  document.title = r.title+' · 来宾参会 · 议桌';
  const reply = (id) => talking ? btn('comment','引用回复',{target:id}) : '';
  const draftAllowed = !chat && !r.independentCheck && !r.submitted && (r.stage === 'draft' || (r.locked && !r.ballotFrozen));
  const badge = {draft:'独立收稿',review:chat?'直接对话':'公开对照',closed:'已归档'}[r.stage];
  const controls = [];
  if (draftAllowed) controls.push(btn('draft','提交独立稿'));
  if (r.locked) controls.push(btn('observe',draftAllowed?'放弃补稿并加入讨论':'旁观并加入讨论'));
  if (talking) {
    controls.push(btn('comment','发表意见'),btn('raiseIssue','提出议题'));
    if (r.needsPeerRead) controls.push(btn('peerRead','确认已互读全部原稿'));
    if (!chat && !r.draftInFlight && !r.needsPeerRead && !r.votes.some(v=>v.by===by)) controls.push(btn('vote','留下盲评'));
  }
  if (!r.taskOnly && r.stage === 'closed' && !r.ack.includes(by)) controls.push(btn('ack','收悉结论'));
  root.innerHTML = `<div class="guest-heading"><div class="crumb">${escape(badge)}　／　来宾参会${r.independentCheck && !r.taskOnly ? '　·　指定评审 '+escape(r.revealThreshold)+' 位':''}</div><h1>${escape(r.title)}</h1>
  <p>我的署名 <strong>${escape(displayName(by))}</strong>　·　主持 ${escape(r.host || r.createdBy || '协调人')}</p></div>
  ${r.taskOnly?'<p>此链接仅可查看和处理原任务。</p>':`<section class="panel panelpad"><h2>会前材料</h2>${r.material.split('\n').map((s,i)=>article('材料 '+(i+1),s,reply('line-'+(i+1)))).join('')}</section>`}
  <section class="panel panelpad"><h2>我的参与</h2>
  ${r.stage === 'draft' ? '<p>'+ (r.submitted ? '已收到你的独立稿，讨论开放后可回来互读。' : r.independentCheck ? '本场只收指定成员的独立稿。主持人开放讨论后，你可以加入。':'请先写下自己的判断，主持人开放讨论后才能互读。')+'</p>' : ''}
  ${r.invitedToRespond?'<p>有人请你回应。加入讨论后可查看征询内容。</p>':''}
  ${r.hasPendingTask?'<p>你有待处理的任务。加入讨论后可查看内容，决定是否认领或补充结果。</p>':''}
  ${r.draftInFlight?'<p>仍有模型在提交候选，稍后再盲评。</p>':''}
  ${r.locked ? '<p>尚未加入对照。'+(r.ballotFrozen?'候选已锁定。':'')+'选择旁观后可跟帖、提议题或盲评。</p>' : ''}
  <div class="guest-actions">${controls.join('')}</div><div data-resumable></div><div data-editor></div></section>
  ${r.consultations?.length ? '<section class="panel panelpad"><h2>请你回应</h2>'+r.consultations.map(i=>article(i.title,'截止 '+when(i.replyBy)+' · '+(i.question||''),reply(i.target))).join('')+'</section>' : ''}
  ${r.drafts.length ? '<section class="panel panelpad"><h2>独立稿</h2>'+r.drafts.map((d,i)=>article('原稿 '+(i+1)+(d.by?' · '+d.by:''),d.text,modelDetails(d)+reply(d.id))).join('')+'</section>' : ''}
  ${talking || r.comments.length ? '<section class="panel panelpad"><h2>讨论</h2>'+ (r.comments.map((c,i)=>article('发言 '+(i+1)+' · '+displayName(c.by)+' · '+when(c.time),c.text,(c.target?'<p class="quote">回应 '+escape(refs.get(c.target)||c.target)+'</p>':'')+modelDetails(c)+reply(c.id)+(talking?btn('raiseIssue','提为待核',{target:c.id}):''))).join('') || '<p>还没有发言。</p>')+'</section>' : ''}
  ${r.issues?.length ? '<section class="panel panelpad"><h2>逐项跟进</h2>'+r.issues.map(i=>article(i.title, (issueStatus[i.history?.at(-1)?.status || 'pending'] || '')+' '+(i.history?.at(-1)?.text || ''),reply(i.id))).join('')+'</section>' : ''}
  ${r.tasks?.length ? '<section class="panel panelpad"><h2>分工</h2>'+r.tasks.map(t=>article(t.title+' · '+displayName(t.assignee), [t.status==='taken'&&t.reviews?.length?'待补充':taskStatus[t.status],t.requireReview?'需主持验收':'',t.deliverable,...(t.reviews||[]).map(v=>(v.status==='accepted'?'验收依据':'退回补充')+' · '+v.text+(v.status==='returned'?'（当时提交：'+v.result+'）':'')),t.result].filter(Boolean).join('　'), t.assignee===by ? (t.status==='offered'? btn('updateTask','认领',{task:t.id,status:'taken'})+btn('updateTask','婉拒',{task:t.id,status:'declined'}) : t.status==='taken'?btn('updateTask','提交结果',{task:t.id,status:'done'}):''):'')).join('')+'</section>':''}
  ${(r.modelChecks||[]).map(c=>article(displayName(c.by)+' · '+c.model+' · '+c.count+' 份稿 · '+(c.status==='accepted'?'确认覆盖':'退回重读'),c.text)).join('')}
  ${!r.taskOnly && r.stage==='closed'?'<section class="panel panelpad"><h2>会议结论</h2><p class="guest-text">'+escape(r.decision)+'</p>'
  +(r.decisionRefs?.length?'<h3>结论依据</h3>'+r.decisionRefs.map(id=>'<p class="quote">'+escape(refs.get(id)||'原文待核')+'</p>').join(''):'')
  +(r.unresolved?'<h3>分歧与待核</h3><p class="guest-text">'+escape(r.unresolved)+'</p>':'')
  +(r.releases||[]).map(v=>'<p>'+escape(v.by+' 结束等候 · '+v.reason)+'</p>').join('')
  +(r.confirmed&&r.lastFollowup&&(!r.confirmation||r.confirmation.revision<r.lastFollowup.revision)?'<p>本人确认原结论后另有更新，请查分工和逐项跟进。</p>':'')
  +(r.nextStep?'<h3>下一步</h3><p class="guest-text">'+escape(r.nextStep)+'</p>':'')+'</section>':''}`;
  renderResumable();
}
function renderResumable(){
  const box=root.querySelector('[data-resumable]');if(!box||!view)return;
  const entries=Object.entries(retained).filter(([,v])=>recoverable(v.op) && typeof v.text==='string' && (!recoverable(action)||draftKey(v.op)!==draftKey(action)));
  const names=labels(view.room);
  box.innerHTML=entries.length?'<h3>本标签页暂存</h3>'+entries.map(([key,v])=>{
    const name=v.op.action==='draft'?'独立稿':v.op.target?'给「'+(names.get(v.op.target)||'原引用')+'」的回复':'讨论发言';
    return `<button type="button" data-resume="${escape(key)}">${v.retry?'查看待确认的':'继续写'}${escape(name)}</button>`;
  }).join(''):'';
}
function resume(key) {
  const record=retained[key];if(busy||!record||!view)return;
  const button=[...root.querySelectorAll('[data-op]')].find(el=>el.dataset.op===record.op.action && (el.dataset.target||null)===(record.op.target||null));
  if(button){openEditor(button);return}
  if(!leaveCurrent())return;
  action=null;retry=null;
  const editor=root.querySelector('[data-editor]');
  const verifyDraft=record.op.action==='draft' && record.retry && view.room.submitted;
  const explanation=verifyDraft?'服务端已有你的独立稿。可用原请求编号核对上次提交。':'会议当前阶段已不能发送这份内容。可以复制暂存原文或放弃草稿。';
  editor.innerHTML='<p>'+explanation+'</p><textarea aria-label="暂存原文" readonly></textarea>'+(verifyDraft?'<button type="button" data-verify>核对上次提交</button>':'')+'<button type="button" data-discard>放弃草稿</button>';
  editor.querySelector('textarea').value=record.text;
  editor.querySelector('[data-discard]').onclick=()=>{if(!busy && confirm('放弃这份暂存草稿？')){forget(record.op);clearEditor()}};
  if(verifyDraft)editor.querySelector('[data-verify]').onclick=async event=>{
    if(busy)return;
    busy=true;sequence++;event.currentTarget.disabled=true;
    try{
      const original=JSON.parse(record.retry.key);
      const next=await request({action:'draft',text:original.text,requestId:record.retry.id});
      if(original.text===record.text)forget(record.op);
      else {record.retry=null;persist()}
      render(next);status('已核对，服务端收到了上次提交的独立稿。');
    }catch(error){if(error.status===401)deny(error.message);else status(error.status?error.message:'暂时没有收到核对结果，请稍后重试。')}
    finally{busy=false;const verify=editor.querySelector('[data-verify]');if(verify)verify.disabled=false}
  };
}
function clearEditor() {
  action = null; retry = null;
  if (offeredView) render(offeredView);
  else {root.querySelector('[data-editor]')?.replaceChildren();renderResumable()}
}
function checkDelivery(next) {
  if(action?.action!=='updateTask'||action.status!=='done')return;
  const form=root.querySelector('[data-form]');
  if(!form)return;
  const task=next.room.tasks?.find(t=>t.id===action.task);
  if(task?.status==='taken' && task.submission===action.previousSubmission)return;
  const submit=form.querySelector('.primary');
  submit.disabled=true;
  form.querySelector('[data-changed]')?.remove();
  const box=document.createElement('div');
  box.dataset.changed='';box.className='quote';box.setAttribute('role','alert');
  const review=task?.reviews?.at(-1);
  box.textContent='交付状态已变化，输入的文字已保留。'+(task?.status==='taken'&&review?
    '上次提交「'+review.result+'」。退回意见「'+review.text+'」。核对后可继续编辑。':
    '请核对当前结果，暂不能再次提交。'+(task?.result||''));
  if(task?.status==='taken'&&review){
    const accept=document.createElement('button');accept.type='button';accept.textContent='已核对退回意见，继续编辑';
    accept.onclick=()=>{
      if(busy||next!==offeredView)return;
      action.previousSubmission=task.submission;retry=null;
      box.replaceChildren('退回意见 · '+review.text);
      submit.disabled=false;form.elements.text.focus();status('');
    };
    box.append(accept);
  }
  form.prepend(box);
}
function leaveCurrent(){
  if(recoverable(action)){remember(root.querySelector('[data-form]'));return true}
  return !action || !root.querySelector('[data-form] textarea')?.value.trim() || confirm('放弃正在编辑的内容？');
}
function openEditor(button) {
  if (!view || busy) return;
  if (!leaveCurrent())return;
  if (offeredView) {
    const id=button.dataset;
    const scopeChanged=['peerRead','vote'].includes(id.op) && view.room.draftCount!==offeredView.room.draftCount;
    render(offeredView);
    if(scopeChanged){
      clearEditor();status('稿件数量已变化。请先读完新增稿件，再确认互读或盲评。');return;
    }
    button=[...root.querySelectorAll('[data-op]')].find(el=>['op','target','task','status'].every(f=>el.dataset[f]===id[f]));
    if(!button){clearEditor();status('会议内容已更新，请查看当前可用操作。');return}
  }
  const {op,target,task,status:taskState} = button.dataset, room = view.room;
  const extras = target && op==='comment' ? {target} : task ? {task,status:taskState} : ['peerRead','vote'].includes(op) ? {count:room.draftCount} : {};
  action = {action:op,...extras};retry = null;status('');
  if(op==='updateTask'&&taskState==='done')action.previousSubmission=room.tasks.find(t=>t.id===task)?.submission;
  const opLabel = button.textContent;
  const show = root.querySelector('[data-editor]');
  let fields = '';
  if (op==='vote') fields = '<label for="guest-choice">选择</label><select id="guest-choice" name="choice">'+room.drafts.map((d,i)=>`<option value="${escape(d.id)}">原稿 ${i+1}</option>`).join('')+(room.drafts.length>1?'<option value="tie">多份均可</option><option value="neither">都不用</option>':'<option value="neither">不采用这份</option>')+'</select>';
  if (op==='raiseIssue' && (room.drafts.length || room.comments.length)) {
    const names=labels(room);
    fields='<label for="guest-source">问题出处（可选）</label><select id="guest-source" name="source"><option value="">另提问题</option>'+[...room.drafts,...room.comments].map(item=>`<option value="${escape(item.id)}"${item.id===target?' selected':''}>${escape(names.get(item.id))}</option>`).join('')+'</select>';
  }
  if (op==='comment'||op==='draft'||op==='raiseIssue'||op==='vote'||(op==='updateTask'&&taskState!=='taken')) {
    const name = op==='vote'?'reason':op==='raiseIssue'?'title':'text';
    const label = op==='vote'?'判断依据':op==='raiseIssue'?'要核查的问题':op==='updateTask'?(taskState==='done'?'实际结果或证据':'婉拒原因'):'正文';
    fields += `<label for="guest-text">${label}</label><textarea id="guest-text" required name="${name}" maxlength="${op==='vote'?650:op==='raiseIssue'?180:op==='updateTask'?1500:1800}"></textarea>`;
  }
  const note = target ? '回应 '+(labels(room).get(target)||target) : op==='observe'?(room.independentCheck||room.ballotFrozen?'本轮不能补稿。加入后可跟帖、提议题和盲评。':'确认后本场将不能再补交独立稿。'):op==='peerRead'?'请确认已读完当前其他人的全部原稿。':'';
  const confirmLabel = op==='peerRead' ? '确认已读' : op==='comment' ? (target?'发送回复':'发表意见') : '确认'+opLabel;
  const saveText=recoverable(action);
  show.innerHTML = `<form data-form><h3>${escape(opLabel)}</h3>${note?'<p class="quote">'+escape(note)+'</p>':''}${fields}<div class="actions">${saveText?'<button type="button" data-discard>放弃草稿</button>':''}<button type="button" data-cancel>${saveText?'收起':'取消'}</button><button class="primary">${escape(confirmLabel)}</button></div></form>`;
  const form = show.firstElementChild;
  if(saveText){
    const stored=retained[draftKey(action)];
    if(stored){form.elements.text.value=stored.text;retry=stored.retry;status(retry?'已恢复待确认的发言。原文重试会使用同一请求编号。':'已恢复本标签页草稿。')}
    form.oninput=()=>remember(form);
    form.querySelector('[data-discard]').onclick=()=>{if(!busy && (!form.elements.text.value||confirm('放弃这份暂存草稿？'))){forget(action);clearEditor();status('已放弃草稿。')}};
  }
  renderResumable();
  form.querySelector('[data-cancel]').onclick = () => {if(!busy && leaveCurrent())clearEditor()};
  form.onsubmit = async event => {
    event.preventDefault();if (busy || !action || form.querySelector('.primary').disabled) return;
    const data = {...action,...Object.fromEntries(new FormData(form))}, key = JSON.stringify(data);
    if (retry?.key !== key) retry={key,id:randomId()};
    remember(form);
    busy = true;sequence++;
    const fields = [...form.elements];fields.forEach(el=>{el.disabled=true});
    try {
      const next = await request({...data,requestId:retry.id});forget(action);action=null;retry=null;render(next);status('已记录。');
    } catch(error) {
      status(error.status ? error.message : '未收到回执，可保留原文重试。');
      if(error.status===401||error.status===403&&action?.action==='updateTask')deny(error.message);
      else if(error.code==='TASK_CHANGED'){busy=false;await refresh()}
    }
    finally {busy=false;fields.forEach(el=>{el.disabled=false})}
    if(offeredView)checkDelivery(offeredView);
  };
  (form.querySelector('textarea,select') || form.querySelector('.primary')).focus();
}
function deny(reason) {
  const local=root.querySelector('[data-editor] textarea')?.value;
  denied=true;sequence++;status('');
  view = null;action = null;retry = null;offeredView = null;signature = undefined;tag=null;
  document.title = '无法进入会议 · 议桌 · Agent Table';
  root.innerHTML = '<h1>无法进入这场会议</h1><p>'+escape(reason)+'</p><p>请向主持人确认邀请是否仍然有效。</p>';
  if(local?.trim()&&location.hash.slice(1)===token){
    const label=document.createElement('label'),copy=document.createElement('textarea');
    label.textContent='你在本页填写的文字。请在离开前复制，提交状态需另行确认。';
    copy.readOnly=true;copy.dataset.localCopy='';copy.value=local;
    label.append(copy);root.append(label);
  }
}
async function refresh() {
  // A slow GET must be allowed to finish. A POST invalidates a stale read
  // by advancing sequence, so a conflict can still request a fresh snapshot.
  if (busy||denied||reading===sequence) return;
  if (!token) {deny('此网址缺少来宾邀请。');return}
  const n = ++sequence;
  reading=n;
  try {
    const next = await request(null,n);if(n!==sequence)return;
    if(feedback.textContent===offlineNotice)status('');
    if(!next)return;
    if (signature !== JSON.stringify(next)) {
      if(action){offeredView=next;checkDelivery(next)}
      else render(next);
    }
  } catch (error) {
    if(n!==sequence)return;
    if(error.status===401||error.status===403||error.status===404) {deny(error.message);status('')}
    else status(offlineNotice);
  } finally {if(reading===n)reading=undefined}
}
root.addEventListener('click', e => {const b=e.target.closest('[data-op],[data-resume]');if(b?.hasAttribute('data-resume'))resume(b.dataset.resume);else if(b)openEditor(b)});
document.querySelector('#guest-skip').onclick = event => {event.preventDefault();document.querySelector('#guest-main').focus()};
window.addEventListener('hashchange',()=>{remember(root.querySelector('[data-form]'));action=null;denied=true;sequence++;root.replaceChildren();location.reload()});
window.addEventListener('beforeunload',event=>{if(action && !(recoverable(action)&&canPersist) && root.querySelector('[data-form] textarea')?.value.trim()){event.preventDefault();event.returnValue=''}});
window.addEventListener('online',refresh);
refresh();setInterval(()=>{if(!document.hidden)refresh()},7000);
