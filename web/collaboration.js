const displayName=value=>String(value??'').replace(/ {2,}/g,s=>'␠'.repeat(s.length));
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const json = async (path, body) => {
  const response = await fetch(path, {cache:'no-store', ...(body ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)} : {})});
  const value = await response.json();
  if (!response.ok) throw Object.assign(Error(value.error || '操作未完成，请重试。'),{code:value.code});
  return value;
};
const date = value => value ? new Date(value).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai', hour12:false}) : '';
const button = (id, label) => `<button type="button" data-collab="${id}">${label}</button>`;

export function initCollaboration(initial, context) {
  let settings = initial, current;
  const dialog = document.createElement('dialog');
  dialog.className = 'collab-dialog';
  dialog.setAttribute('aria-labelledby', 'collab-title');
  dialog.innerHTML = '<div class="dlghead"><h2 id="collab-title"></h2><button type="button" data-end aria-label="关闭">×</button></div><div data-body></div><p data-feedback role="status"></p>';
  document.body.append(dialog);
  const select = selector => dialog.querySelector(selector);
  const body = select('[data-body]'), message = value => {select('[data-feedback]').textContent = value};
  const valid = evt => current === evt && dialog.open && context.room()?.id === evt.room && context.actor() === evt.by;
  const gate = (evt, operation) => async event => {
    event.preventDefault();
    if (!valid(evt) || evt.busy) return;
    evt.busy = true;
    const target = event.submitter || event.currentTarget;
    target.disabled = true; message('');
    try {await operation(event)}
    catch (error) {if (valid(evt)) message(error.message)}
    finally {evt.busy = false; target.disabled = false}
  };
  function close() {
    if (current?.busy) {message('请求正在处理，请稍候。'); return}
    if (current?.dirty && !window.confirm('放弃尚未发送的内容？')) return;
    dialog.close();
  }
  select('[data-end]').onclick = close;
  dialog.oncancel = event => {event.preventDefault(); close()};
  dialog.onclose = () => {
    if (current && context.room()?.id===current.room && context.actor()===current.by && document.activeElement===document.body)
      document.querySelector('[data-collab="'+current.action+'"]')?.focus({preventScroll:true});
    current = null; body.replaceChildren();
  };
  document.addEventListener('click', async event => {
    const action = event.target.closest('[data-collab]')?.dataset.collab;
    const room = context.room(), by = context.actor();
    if (!action || !room || by !== (room.host || room.createdBy || '协调人')) return;
    const evt = current = {room:room.id, by, action};
    select('#collab-title').textContent = action === 'invite' ? '本场来宾' : '请模型发言';
    message(''); body.textContent = '正在读取…'; dialog.showModal();
    try {
      if (action === 'invite') await invitations(evt);
      else await models(evt, room);
    } catch (error) {if (valid(evt)) {body.replaceChildren(); message(error.message)}}
  });
  function shareLink(token) {
    return new URL('/guest#' + encodeURIComponent(token), settings.guestBaseUrl).href;
  }
  async function invitations(evt) {
    const params = new URLSearchParams({room:evt.room,actor:evt.by});
    const [data, fresh] = await Promise.all([json('/api/guest/invites?' + params),json('/api/collaboration')]);
    if (!valid(evt)) return;
    settings = fresh;
    const room = context.room(), active = room.stage !== 'closed';
    const interfaces = settings.interfaces || [];
    const live = i => !i.revokedAt && Date.parse(i.expiresAt) > Date.now();
    const renewals = active ? [] : (room.tasks || []).flatMap(t => {
      if (!['offered','taken','submitted'].includes(t.status)) return [];
      const links = data.invites.filter(i => i.guest===t.assignee);
      if (links.some(i => live(i) && (!i.task || i.task===t.id))) return [];
      const prior = links.findLast(i => !i.task);
      return prior ? [{t,prior}] : [];
    });
    body.innerHTML = `
      <p class="minor">每条链接对应本场的一个署名。拿到链接的人可用这个署名参会。</p>
      <details class="collab-network"><summary>来宾连接范围 · ${settings.guestLan ? '已开启跨设备访问' : '仅本机'}</summary>
      <p>${settings.guestLan ? '同一受信网络的来宾可打开来宾网址。停止共享会断开其他设备的后续请求。' : '本机浏览器和本地 Agent 可直接参会。来宾使用其他设备时，可在受信局域网内开启共享。'}</p>
      ${settings.guestLan ? '<button type="button" data-stop>停止局域网共享</button>' : interfaces.length ? '<label for="collab-network">本机网络地址</label><select id="collab-network">' + interfaces.map(i => `<option value="${escape(i.address)}">${escape(i.name)} · ${escape(i.address)}</option>`).join('') + '</select><button type="button" data-share>开启局域网来宾入口</button>' : '<p class="minor">当前没有可共享的网卡地址。</p>'}
      <p class="minor">跨网络可为来宾端口配置 HTTPS 代理。主持端请保留本机访问。</p></details>
      ${active ? `<form data-issue><label for="collab-kind">邀请谁</label><select id="collab-kind" name="kind"><option value="human">来宾</option><option value="agent">Agent</option></select>
      <label for="collab-name">会议署名</label><input id="collab-name" name="guest" maxlength="64" required placeholder="例如 林晨"><label class="collab-check" data-claim-row hidden><input name="claim" type="checkbox">授权使用本场已有署名及其原有参会资格</label>
      <div class="actions"><button class="primary">生成本场邀请</button></div></form>` : ''}
      <section data-link aria-live="polite"></section>${renewals.length?`<h3>续签未完任务</h3><p>每条新链接只允许处理一项原任务，无法浏览会议。</p>${renewals.map(({t},i)=>`<p><button type="button" data-renew-task="${i}">续签 · ${escape(displayName(t.assignee))} · ${escape(t.title)}（${escape(t.id)}）</button></p>`).join('')}`:''}<h3>已发邀请</h3><ul class="collab-invites">${data.invites.length ? data.invites.map(inv => {
        const live = !inv.revokedAt && Date.parse(inv.expiresAt) > Date.now();
        return `<li><div><strong>${escape(displayName(inv.guest))}</strong> · ${inv.kind === 'agent' ? 'Agent' : '来宾'}${inv.task?' · 单项任务 '+escape(inv.task):''}<small>${inv.revokedAt ? '已撤销' : live ? '有效至 ' + escape(date(inv.expiresAt)) + '（北京时间）' : '已到期'}</small></div>${live ? '<button type="button" data-revoke="' + escape(inv.id) + '">撤销</button>' : ''}</li>`;
      }).join('') : '<li>暂无邀请</li>'}</ul>`;
    const network = select('[data-share]') || select('[data-stop]');
    if (network) network.onclick = gate(evt, async () => {
      const enabling = network.hasAttribute('data-share');
      await json('/api/collaboration', enabling ? {action:'share', address:select('#collab-network').value} : {action:'stopSharing'});
      await invitations(evt);
      if (valid(evt)) message(enabling ? '已开启局域网来宾入口。新复制的链接使用共享地址。' : '已停止局域网共享。');
    });
    for (const revoke of body.querySelectorAll('[data-revoke]')) revoke.onclick = gate(evt, async () => {
      if (!window.confirm('撤销这条来宾链接？已提交的发言将保留。')) return;
      await json('/api/guest/invites', {action:'revoke',room:evt.room,by:evt.by,id:revoke.dataset.revoke});
      if (evt.issued?.id === revoke.dataset.revoke) delete evt.issued;
      await invitations(evt);
      if (valid(evt)) message('来宾链接已撤销。');
    });
    for (const button of body.querySelectorAll('[data-renew-task]')) button.onclick = gate(evt, async () => {
      const {t,prior} = renewals[button.dataset.renewTask];
      if (!window.confirm('确认授权原署名「'+displayName(prior.guest)+'」继续处理「'+t.title+'」并查看该任务的提交及验收记录？')) return;
      const {invite,token} = await json('/api/guest/invites',{action:'renewTask',by:evt.by,room:evt.room,kind:prior.kind,guest:prior.guest,previous:prior.id,task:t.id,claimExisting:true});
      if (!valid(evt)) return;
      evt.issued = {token,...invite};
      await context.sync();
      await invitations(evt);
    });
    const form = select('[data-issue]');
    if (form) {
      form.elements.kind.onchange = () => {form.elements.guest.placeholder = form.elements.kind.value === 'agent' ? '例如 产品评审助手' : '例如 林晨'};
      form.elements.guest.oninput = () => {
        const known = (context.room()?.guests || []).includes(form.elements.guest.value.trim());
        form.elements.claim.checked = false;
        form.elements.claim.required = known;
        select('[data-claim-row]').hidden = !known;
      };
      form.onsubmit = gate(evt, async () => {
        const {invite,token} = await json('/api/guest/invites', {action:'issue', by:evt.by,room:evt.room, kind:form.elements.kind.value, guest:form.elements.guest.value.trim(), claimExisting:form.elements.claim.checked});
        if (!valid(evt)) return;
        evt.issued = {token, ...invite};
        await context.sync();
        await invitations(evt);
      });
    }
    if (evt.issued) {
      const link = shareLink(evt.issued.token);
      const value = evt.issued.task && evt.issued.kind === 'agent' ? `请以「${evt.issued.guest}」继续原任务，链接 ${link} 仅限该任务。GET /api/guest/session 查看交付要求，POST 仅可用 updateTask 更新任务 ${evt.issued.task}。Authorization 使用 Bearer 加链接 # 后的凭证。` : evt.issued.kind === 'agent' ? `请以「${evt.issued.guest}」参加这场会议。来宾入口 ${link}\n用浏览器打开链接即可参会。程序接口为 ${new URL('/api/guest/session',link).href}，Authorization 使用 Bearer 加链接 # 后的凭证。GET 读取本署名视图，POST 发言示例 {"action":"comment","text":"你的意见","requestId":"每次操作生成一个 UUID"}。` : link;
      select('[data-link]').innerHTML = '<label for="collab-copy">' + escape(displayName(evt.issued.guest)) + '的' + (evt.issued.kind === 'agent' ? 'Agent 接入说明' : '来宾链接') + '</label><textarea id="collab-copy" readonly></textarea><div class="row"><small>关闭后不能再查看这条链接。</small><button type="button" data-copy>复制</button></div>';
      select('#collab-copy').value = value;
      select('[data-copy]').onclick = async () => {
        try {await navigator.clipboard.writeText(value); message('已复制。')} catch {select('#collab-copy').select(); message('已选中，请复制。')}
      };
    }
  }
  const pendingAsks = new Map();
  async function models(evt, room, selected) {
    const cacheKey = 'agent-table-model-request:' + JSON.stringify([evt.room,evt.by]);
    // Keep unrelated requests (including two for the same provider) separate.
    // Old tabs saved a single request under this key.
    let queue=pendingAsks.get(cacheKey);
    if(!queue){
      let saved;
      try{saved=JSON.parse(sessionStorage.getItem(cacheKey))}catch{}
      queue=(Array.isArray(saved)?saved:[saved]).filter(item=>item?.requestId&&item.data?.room===evt.room&&item.data.by===evt.by&&Array.isArray(item.data.refs));
      pendingAsks.set(cacheKey,queue);
    }
    let prior=selected===undefined?queue.at(-1):queue.find(item=>item.requestId===selected);
    let state = prior ? 'unknown' : '';
    function remember(value,replace=!value) {
      const index=queue.indexOf(prior);
      if(replace&&index!==-1)queue.splice(index,1);
      if(value)queue.push(value);
      prior = value;
      try{if(queue.length)sessionStorage.setItem(cacheKey,JSON.stringify(queue));else sessionStorage.removeItem(cacheKey)}catch{
        // Never restore an older version of the queue after a failed write.
        try{sessionStorage.removeItem(cacheKey)}catch{}
        evt.volatile=true;
      }
      requests();
    }
    function reopen(id){
      if(!valid(evt)||evt.busy||evt.dirty&&!window.confirm('切换请求会放弃还未发送的编辑，是否继续？'))return;
      const next=current={room:evt.room,by:evt.by,action:evt.action,volatile:evt.volatile};
      message('');body.textContent='正在核对请求…';
      models(next,context.room(),id).catch(error=>{if(valid(next))message(error.message)});
    }
    function requests(){
      if(!valid(evt))return;
      select('[data-ask-list]')?.remove();
      if(!queue.length)return;
      const box=document.createElement('div');
      box.dataset.askList='';
      box.innerHTML='<p class="minor">本标签页待核对 · '+queue.length+' 项。切换只查回执，不会调用模型。'+(evt.volatile?' 暂存空间不足，刷新前请保存原文。':'')+'</p>';
      for(const item of queue){
        const pick=document.createElement('button');
        pick.type='button';pick.disabled=item===prior;
        if(item!==prior)pick.dataset.askPick=item.requestId;else pick.setAttribute('aria-current','true');
        pick.title=item.requestId;
        pick.textContent=(item===prior?'当前 · ':'')+item.data.provider+' · '+item.requestId.slice(0,8)+' · '+Array.from(item.data.prompt||'').slice(0,24).join('');
        pick.onclick=()=>reopen(item.requestId);
        box.append(pick);
      }
      if(prior){
        const fresh=document.createElement('button');
        fresh.type='button';fresh.textContent='另写问题';fresh.onclick=()=>reopen(null);box.append(fresh);
        if(!evt.sending&&['released','failed','notReceived'].includes(state)){
          const discard=document.createElement('button');
          discard.type='button';discard.textContent='移除当前暂存';
          discard.onclick=()=>{
            if(!valid(evt)||evt.busy||!window.confirm('清除本标签页的当前问题及编辑？会议记录和模型调用不受影响。'))return;
            remember(null);evt.dirty=false;reopen(null);
          };
          box.append(discard);
        }
      }
      body.prepend(box);
    }
    function lookup() {
      return json('/api/models/ask?' + new URLSearchParams({room:evt.room,actor:evt.by,requestId:prior.requestId}));
    }
    function done(result) {
      remember(null);evt.dirty=false;
      body.textContent=result.by+'已提交'+(result.mode==='draft'?'独立稿。':'讨论发言。');
      requests();
      message('');
    }
    if (prior) {
      try {
        const result=await lookup();
        if (!valid(evt)) return;
        state=result.state;
        if (state==='done') {done(result);await context.sync();return}
      } catch {if (!valid(evt)) return}
    }
    let list=[];
    try{list=(await json('/api/models')).models}
    catch(error){if(!queue.length)throw error}
    if (!valid(evt)) return;
    if (!list.length&&!prior) {body.innerHTML = '<p>这台会议服务还没有可用模型。把模型清单放入 <code>.local/models.json</code>，或用同一 JSON 格式设置 <code>AGENT_TABLE_MODELS</code>。如接口需要密钥，在本机设置清单指定的环境变量，重启服务读取新密钥。</p><p class="minor">要接入已有的 Agent，可从「邀请来宾或 Agent」取得接入说明。命令行来宾使用 <code>guest-agent.mjs</code>，项目 README 有示例。</p>';requests();return}
    const draft = room.purpose !== 'chat' && !room.independentCheck && !room.ballotFrozen;
    const comment = room.stage === 'review';
    if (!comment && !draft) {body.textContent = '本场只收指定成员的独立稿。讨论开放后可请模型发言。';return}
    body.innerHTML = `<form data-ask><label for="collab-provider">发言模型</label><select id="collab-provider" name="provider" required>${list.map(p=>`<option value="${escape(p.id)}">${escape(p.label)} · ${escape(p.model)} · ${escape(p.providerVersion.slice(0,10))}</option>`).join('')}</select><button type="button" data-reload-providers hidden>刷新模型清单</button>
      <label for="collab-mode">发言方式</label><select id="collab-mode" name="mode">${comment ? '<option value="comment">讨论发言</option>' : ''}${draft ? '<option value="draft">独立稿</option>' : ''}</select>
      <label for="collab-prompt">给模型的问题</label><textarea id="collab-prompt" name="prompt" required maxlength="1800"></textarea>
      <label class="collab-check"><input type="checkbox" name="publishQuestion">公开提问原文（跟帖发布时可见，独立稿归档后可见）</label>
      <fieldset class="collab-refs"><legend>随问题发送的会议内容</legend><div data-refs></div></fieldset>
      <div data-reply hidden><label for="collab-target">回复哪条（可选）</label><select id="collab-target" name="target"></select></div>
      <label class="collab-check" data-observe hidden><input type="checkbox" name="observe">若该模型尚未入场，允许其放弃独立稿资格并加入讨论</label>
      <p class="minor" data-scope></p><div class="actions"><button class="primary" data-ask-send>发送给模型并记入会议</button><button type="button" data-ask-status hidden>查询原请求（不调用模型）</button><button type="button" data-ask-again hidden>重新调用同一模型</button></div></form>`;
    const form = select('[data-ask]');
    requests();
    const background=document.createElement('button');
    background.type='button';background.dataset.askBackground='';background.hidden=true;
    background.textContent='转到后台等候，继续开会';
    background.onclick=()=>{if(valid(evt)&&evt.sending)dialog.close()};
    body.append(background);
    function replyOptions() {
      const refs = [...form.querySelectorAll('[name=reference]:checked')].filter(el=>el.value!=='title' && el.value!=='material');
      const before = form.elements.target.value;
      select('[data-reply]').hidden = form.elements.mode.value!=='comment' || !refs.length;
      form.elements.target.innerHTML = '<option value="">'+(refs.length===1?'回复唯一勾选的来源':'普通发言')+'</option>' + refs.map(el=>`<option value="${escape(el.value)}">${escape(Array.from(el.nextElementSibling.textContent).slice(0,80).join(''))}</option>`).join('');
      if (refs.some(el=>el.value===before)) form.elements.target.value=before;
    }
    function options() {
      const commenting = form.elements.mode.value === 'comment';
      const sources = [['title','议题',room.title], ...room.material.split('\n').map((text,i)=>['line-'+(i+1),'材料 '+(i+1),text])];
      if (commenting) sources.push(...room.drafts.map((d,i)=>[d.id,'原稿 '+(i+1),d.text]), ...room.comments.map((c,i)=>[c.id,'发言 '+(i+1)+' · '+displayName(c.by),c.text]));
      select('[data-refs]').innerHTML = sources.map(([id,label,text])=>`<label class="collab-check"><input type="checkbox" name="reference" value="${escape(id)}"><span><b>${escape(label)}</b>　${escape(text)}</span></label>`).join('');
      const observe = commenting && room.purpose !== 'chat';
      select('[data-observe]').hidden = !observe; form.elements.observe.checked = false;
      const provider = list.find(p=>p.id === form.elements.provider.value);
      if(!provider){select('[data-scope]').textContent='请重新选择接收方，核对模型名称和版本后再发送。';replyOptions();return}
      select('[data-scope]').textContent = '将把问题及勾选的原文发送到 '+provider.label+' 的模型接口。返回内容以「'+provider.by+'」记入本场。' + (commenting && room.requirePeerRead && room.drafts.length >= 2 ? '交稿模型可分批互读。勾选本批原稿，每次单独发送，逐稿短引和判断收齐后由主持核对。' : '');
      replyOptions();
    }
    options();
    form.elements.mode.onchange = options;
    form.elements.provider.onchange = () => {
      const target=form.elements.target.value,observe=form.elements.observe.checked;
      const refs=[...form.querySelectorAll('[name=reference]:checked')].map(el=>el.value);
      options();for(const el of form.querySelectorAll('[name=reference]'))el.checked=refs.includes(el.value);
      replyOptions();form.elements.target.value=target;form.elements.observe.checked=observe;
      message('');actions();
    };
    function chooseAgain(){
      select('[data-reload-providers]').hidden=false;
      form.elements.provider.innerHTML='<option value="">请重新选择接收方</option>'+list.map(p=>
        '<option value="'+escape(p.id)+'">'+escape(p.label+' · '+p.model+' · '+p.providerVersion.slice(0,10))+'</option>').join('');
      select('[data-scope]').textContent='已保留问题和勾选项。请核对模型和版本，选择后再发送。';
      evt.dirty=true;
    }
    async function reloadList(){
      const data=await json('/api/models');
      if(!valid(evt))return;
      list=data.models;
      chooseAgain();actions();
    }
    function dataFromForm() {
      const provider=form.elements.provider.value;
      return {room:evt.room, by:evt.by, provider, providerVersion:list.find(p=>p.id===provider)?.providerVersion, mode:form.elements.mode.value, prompt:form.elements.prompt.value.trim(), ...(form.elements.publishQuestion.checked?{publishQuestion:true}:{}), refs:[...form.querySelectorAll('[name=reference]:checked')].map(el=>el.value), ...(form.elements.observe.checked ? {observe:true} : {}), ...(form.elements.mode.value==='comment' && form.elements.target.value ? {target:form.elements.target.value} : {})};
    }
    const original = () => prior && JSON.stringify(dataFromForm()) === JSON.stringify(prior.data);
    const canRestart = () => ['failed','released'].includes(state);
    const frozenDraft = () => form.elements.mode.value==='draft' && !draft;
    function actions() {
      const again=!frozenDraft() && !!original() && canRestart();
      select('[data-ask-status]').hidden=!prior;
      select('[data-ask-again]').hidden=!again;
      select('[data-ask-send]').hidden=again || frozenDraft() || !list.length;
    }
    function report(result) {
      state=result.state;
      if (state==='done') {
        if (!evt.dirty || original()) {done(result);return}
        // The receipt applies only to the earlier request, not edits made during lookup.
        remember(null);actions();
        message('上次发言已记入会议。当前编辑的内容仍未发送。');
        return;
      }
      requests();
      const hints={
        sending:'会议服务正在等模型回复。可稍后查询原请求。',
        released:'主持人已结束等候，迟到内容只供主持核对，不计入发言。',
        notReceived:'会议服务还没有收到这个编号。原文重试会沿用原编号。',
        failed:'本次调用未记入会议。重发会发起一次新调用，供应商可能再次计费。',
        unconfirmed:'上次调用仍在等候。请先查会议记录，或由主持人结束等候后再重新调用。',
        unknown:'未收到会议服务回执。可以查询原请求，或原文重试，编号保持相同。'
      };
      message([result.error,hints[state],frozenDraft()?'独立稿已锁定，原请求仅供核对。如需公开讨论，请主动切换发言方式并核对问题和材料。':''].filter(Boolean).join(' '));actions();
    }
    if (prior) {
      const saved=prior.data;
      if (list.some(p=>p.id===saved.provider)) form.elements.provider.value=saved.provider;
      if (saved.mode==='draft' && !draft) {
        const option=new Option('独立稿（已锁定，仅供核对）','draft');
        option.disabled=true;form.elements.mode.add(option);
      }
      form.elements.mode.value=saved.mode;
      options();form.elements.prompt.value=saved.prompt;form.elements.publishQuestion.checked=!!saved.publishQuestion;
      for(const el of form.querySelectorAll('[name=reference]'))el.checked=saved.refs.includes(el.value);
      form.elements.observe.checked=!!saved.observe;replyOptions();
      if(saved.target)form.elements.target.value=saved.target;
      report({state});
      if(!list.some(p=>p.id===saved.provider&&p.providerVersion===saved.providerVersion)){
        chooseAgain();evt.dirty=false;actions();message(list.length?'原请求的模型配置有变，请先查回执，核对接收方。':'模型清单暂不可用。可切换原请求、复制问题或查询回执，暂不能发送。');
      }
    }
    select('[data-reload-providers]').onclick=gate(evt,reloadList);
    form.oninput = e => {evt.dirty = true;if(e.target.name==='reference') replyOptions(); actions()};
    form.onchange = actions;
    select('[data-ask-status]').onclick=gate(evt,async()=>{
      const status=await lookup();
      if (!valid(evt)) return;
      report(status);if (status.state==='done') await context.sync();
    });
    select('[data-ask-again]').onclick=()=>form.requestSubmit();
    form.onsubmit = gate(evt, async () => {
      if(frozenDraft()){message('独立稿已锁定，不能再提交。');return}
      const data=dataFromForm();
      if(!data.providerVersion){message('请选择有效的模型版本。');return}
      const newCall = !prior || !original() || canRestart();
      if (prior && newCall && state!=='notReceived' &&
          !window.confirm('这将发起新的模型调用，供应商可能再次计费。确认发送？')) return;
      const replace=original()&&canRestart();
      evt.sending=true;background.hidden=false;
      if (newCall) remember({requestId:crypto.randomUUID(),data},replace);
      else requests();
      evt.dirty=false;
      state='unknown';
      message('正在等待模型回复…');
      const fields = [...form.querySelectorAll('input,select,textarea,button')]; fields.forEach(el=>{el.disabled=true});
      try {
        const result = await json('/api/models/ask?actor='+encodeURIComponent(evt.by), {...data,requestId:prior.requestId});
        if (!valid(evt)) return;
        done(result);await context.sync();
      } catch (error) {
        if (!valid(evt)) return;
        if (!prior) {message('发言已记入会议。请刷新页面查看。');return}
        if(error.code==='PROVIDER_CHANGED'||error.code==='MODEL_BOUND'){
          remember(null);state='';list=[];chooseAgain();actions();
          try {await reloadList()}catch{message('未发送，无法重新读取模型配置，请稍后刷新清单。');return}
          if(valid(evt))message(error.message);
          return;
        }
        if (error instanceof TypeError) {report({state:'unknown'});return}
        let status;
        try {status=await lookup()} catch {}
        if (!valid(evt)) return;
        report({...status,state:status?.state||'unknown',error:status?.error||error.message});
      } finally {
        fields.forEach(el=>{el.disabled=false});
        evt.sending=false;background.hidden=true;
        if(valid(evt))requests();
      }
    });
  }
  return {
    hasUnsaved:()=>dialog.open && !!current?.dirty,
    leave:()=>{if(dialog.open)dialog.close()},
    panel(room) {
    return '<section class="panel panelpad collab-panel"><h2>本场协作</h2>' +
      (settings.invitations ? button('invite',room.stage==='closed'?'管理来宾链接':'邀请来宾或 Agent') : '') +
      (settings.models && room.stage!=='closed' ? button('model','请模型发言') : '') + '</section>';
  }};
}
