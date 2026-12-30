const $ = q=>document.querySelector(q);
const desk=$('#desk'), dialog=$('#popup'), content=$('#content');
const uuid=()=>crypto.randomUUID();
const esc=x=>String(x).replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'}[c]));
const seatNames=['青岚','白芷','闻舟','南枝','照野','行云'];
const roles={shadow:'潜影',guard:'守卫',seer:'观星者',villager:'行客'};
const types={bot:'本地策略',human:'真人',agent:'外接助手',model:'接口模型'};
const actions={speak:'发言',inspect:'查验',guard:'守护',attack:'袭击',vote:'投票'};
const winners={good:'好人获胜',shadow:'潜影获胜',draw:'和局'};
const phase=g=>g.winner?winners[g.winner]:g.phase==='night'?'入夜':g.phase==='speak'?'白日议事':g.runoff?'平票加投':'密投';
const weekdays=['','一','二','三','四','五'];
const day=g=>'第'+weekdays[g.day]+(g.phase==='night'?'夜':'日');
const tips={shadow:'隐瞒身份，设法让潜影占到存活人数的一半。',seer:'你可以查验他人。何时公开结果由你决定。',guard:'从第二夜起守护一人，可自守，不可连守同一人。',villager:'留意谁的发言与投票矛盾，找出两名潜影。'};
const nowKey=id=>'mist:seat:'+id;
const record=id=>{try{return JSON.parse(localStorage.getItem(nowKey(id))||'null')}catch{return null}};
let current,access=null,auto=true,busy=false,timer,route=0,concealed=false,posting=false,toastTimer,modelList=[],modelError=false;
let mode='human',roster;
const button=(action,text,cls='')=>'<button type="button" data-action="'+action+'" class="'+cls+'">'+text+'</button>';
const badge=n=>'<span class="avatar tone'+n+'">'+n+'</span>';
const stamp='<span class="stamp" aria-hidden="true">六<br>席</span>';
function flash(text){
  const t=$('#notice');t.hidden=false;t.textContent=text;clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>t.hidden=true,4700);
}
function popup(title,html){
  $('#modal-title').textContent=title;content.innerHTML=html;
  if(!dialog.open)dialog.showModal();
}
async function call(path,key,data){
  const headers={};if(key)headers['X-Arena-Key']=key;
  if(data)headers['Content-Type']='application/json';
  const res=await fetch(path,{cache:'no-store',headers,signal:AbortSignal.timeout(60000),
    ...(data?{method:'POST',body:JSON.stringify(data)}:{})});
  const out=await res.json().catch(()=>null);
  if(!res.ok||!out)throw Error(out?.error||'暂时无法读取游戏，请刷新。');
  return out;
}
const preset=who=>seatNames.map((_,i)=>who==='human'&&i===3?'human':'bot');
function lobby(games){
  document.title='雾隐局 · 议桌';
  const ongoing=games.filter(g=>!g.winner);
  const done=games.filter(g=>g.winner);
  desk.innerHTML=`<section class="banner">
    <div class="banner-text"><p class="eyebrow"><i></i> 六人推理 · 隐藏身份</p>
    <h1>雾隐局${stamp}</h1>
    <p class="intro">六人围坐，两名潜影。<br>谁在说谎，天亮后见分晓。</p></div>
  </section>
  <section class="setup">
    <div class="row"><h2>入局方式</h2>
      <div class="switch"><button data-action="human">我来玩</button><button data-action="bots">看 AI 对局</button></div></div>
    <div id="setup-players"></div>
    <div class="row start"><div><p class="help" id="setup-hint"></p>${button('setup','安排席位 <span aria-hidden="true">↗</span>','plain')}</div>
    ${button('start','开始对局　→','primary')}</div>
  </section>
  <section class="history"><div class="row"><h2>对局记录</h2>${button('refresh','刷新','plain')}</div>
  ${games.length?historyRows(ongoing)+ (done.length?'<details '+(!ongoing.length?'open':'')+'><summary>已结束 · '+done.length+' 局</summary>'+historyRows(done)+'</details>':''):'<p class="help empty">还没有对局。开局后可在这里继续游戏或回看记录。</p>'}</section>`;
  updateSeats();
}
function historyRows(list){
  return list.map(g=>{
    const mine=record(g.id);
    const label=g.winner?'复盘':mine?'继续':'旁观';
    const time=new Date(g.created).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
    return `<a href="#${mine?'play':'watch'}/${g.id}" class="game-row"><span><b>${time}　${day(g)} · ${phase(g)}</b><small>${esc(g.names.join(' / '))}</small></span><strong>${label} →</strong></a>`;
  }).join('');
}
const playerLabel=(v,i)=>v==='human'?'你':v==='agent'?'助手'+(i+1):v==='bot'?seatNames[i]:modelList.find(m=>'model:'+m.id===v)?.label||'模型';
function updateSeats(){
  for(const b of document.querySelectorAll('.switch button'))b.setAttribute('aria-pressed',String(b.dataset.action===mode));
  $('#setup-players').innerHTML=roster.map((v,i)=>`<button class="seat-pick ${v==='human'?'you':''}" data-action="setup" data-idx="${i}" title="调整 ${i+1} 号席位">${badge(i+1)}<b>${esc(playerLabel(v,i))}</b><small>${types[v.split(':')[0]]}</small></button>`).join('');
  const models=roster.filter(s=>s.startsWith('model:')).length,agents=roster.filter(s=>s==='agent').length;
  $('#setup-hint').textContent=(mode==='human'?'你坐 '+(roster.indexOf('human')+1)+' 号位。':'你将以旁观视角观看。')+
    (models?'模型按阶段手动调用，可能计费。':'')+(agents?'开局后复制助手入场码。':'')+
    (!models&&!agents?'本地策略对局，不调用模型。':'');
}
async function setup(idx){
  const seq=route;
  try{modelList=(await call('/api/models')).models;modelError=false}catch{modelError=true;modelList=[]}
  if(seq!==route||current)return;
  const sel=roster.map((v,i)=>{
    const opts=[['human','你 · 本人'],['bot',seatNames[i]+' · 本地策略'],['agent','外接助手 · 独立入场码'],...modelList.map(m=>['model:'+m.id,'模型 · '+m.label+' / '+m.model])];
    return '<label>'+badge(i+1)+'<select aria-label="'+(i+1)+' 号席位" data-seat="'+i+'">'+opts.map(([k,l])=>'<option value="'+esc(k)+'" '+(k===v?'selected':'')+'>'+esc(l)+'</option>').join('')+'</select></label>';
  }).join('');
  popup('安排六个席位',`<p>选“你”可更换座位。全部交给助手时，你将旁观。</p>
    <div id="choices">${sel}</div>
    <p class="help">本地策略按线索和票型出招。外接助手需手动传递专属入场码，未接入时会等待。</p>
    <p class="help">${modelError?'模型配置读取失败。':!modelList.length?'暂无接口模型。可在会议室的 models.json 配置后重新打开。':'接口模型将收到本席私有线索、公开发言和票型。点击推进时才会调用，可能计费。'}</p>
    <div class="row">${button('reset','恢复默认','plain')}${button('save','确认席位','primary')}</div>`);
  $('#choices').onchange=e=>{
    if(e.target.value==='human')for(const s of content.querySelectorAll('select'))if(s!==e.target&&s.value==='human')s.value='bot';
  };
  if(idx!==undefined)content.querySelectorAll('select')[idx]?.focus();
}
async function create(){
  if(posting)return;
  posting=true;
  const seq=route;
  try{
    const id=uuid(),key=uuid(),tokens={};
    const seats=roster.map((v,i)=>{
      if(v==='agent')return {type:v,token:tokens[i+1]=uuid()};
      if(v.startsWith('model:')){
        const m=modelList.find(x=>'model:'+x.id===v);
        if(!m)throw Error('请在「安排席位」重新选择接口模型。');
        return {type:'model',id:m.id,version:m.providerVersion};
      }
      return {type:v};
    });
    // Persist before dispatch so a lost creation response is recoverable from the lobby.
    localStorage.setItem(nowKey(id),JSON.stringify({key,tokens}));
    await call('/api/arena',key,{action:'create',id,requestId:id,seats});
    if(seq===route)location.hash='play/'+id;
  }catch(e){flash(e.message+' 如未收到回执，请刷新查看对局记录。')}
  finally{posting=false}
}
function seatList(g){
  return g.players.map(p=>{
    const isMe=g.self?.seat===p.seat;
    const note=p.role?roles[p.role]:isMe?'你的席位':types[p.type];
    return `<div class="person ${p.alive?'':'out'} ${g.speaker===p.seat?'speaking':''}">
      ${badge(p.seat)}<span><b>${isMe?'你':esc(p.name)}</b><small>${esc(note)}</small></span>
      <em>${!p.alive?'出局':g.speaker===p.seat?'发言中':''}</em></div>`;
  }).join('');
}
function roleCard(g){
  const me=g.self;
  if(!me)return '<div class="watch">旁观视角 · 只看公开信息</div>';
  const info=me.checks.map(c=>'第'+c.day+'夜查验 '+c.target+' 号 · '+(c.shadow?'潜影':'好人'));
  if(me.allies.length)info.push('同伴是 '+me.allies[0]+' 号');
  if(me.lastGuard)info.push('上次守护 '+me.lastGuard+' 号');
  return `<div class="identity"><div class="row"><b>${me.seat} 号 · ${concealed?'身份已收起':roles[me.role]}</b>
  ${button('hide',concealed?'查看':'收起','plain')}</div>
  ${concealed?'':'<p>'+tips[me.role]+'</p>'+info.map(t=>'<strong>'+t+'</strong>').join('')}</div>`;
}
function eventRow(e,g){
  if(e.type==='speech'){
    const p=g.players[e.seat-1];
    return `<div class="speech">${badge(p.seat)}<div><b>${esc(p.name)}</b><p>${esc(e.text)}</p></div></div>`;
  }
  if(e.type==='vote'){
    const tally={};
    for(const v of e.votes)(tally[v.target]??=[]).push(v.seat);
    return '<div class="ballot"><b>'+(e.runoff?'加投':'首轮')+'票型</b>'+Object.keys(tally).sort((a,b)=>tally[b].length-tally[a].length).map(n=>
      '<p><b>'+n+' 号　'+tally[n].length+' 票</b><span>来自 '+tally[n].join('、')+' 号</span></p>').join('')+'</div>';
  }
  const text=e.type==='out'?e.seat+' 号'+(e.reason==='attack'?'夜里遇袭':'被投票')+'出局，身份是'+roles[e.role]:
    e.type==='peace'?(e.day===1?'首夜只查验，六人平安。':'昨夜平安，无人出局。'):
    e.type==='tie'?e.targets.join('、')+' 号并列，存活玩家再投一次。':'加投仍平，本轮无人出局。';
  return '<p class="entry '+(e.type==='out'?'exit':'')+'">'+text+'</p>';
}
function timeline(g){
  let body='';
  for(let d=1;d<=g.day;d++){
    const events=g.events.filter(e=>e.day===d);
    body+='<h3>第'+weekdays[d]+'日</h3>';
    if(g.winner){
      body+='<div class="clues">'+g.replay.filter(e=>e.day===d).map(e=>e.seat+' 号'+actions[e.kind]+' '+e.target+' 号'+(e.kind==='inspect'?'（'+(g.players[e.target-1].role==='shadow'?'潜影':'好人')+'）':'')).join('　·　')+'</div>';
    }
    body+=events.map(e=>eventRow(e,g)).join('');
  }
  if(g.phase==='night')body+='<p class="night">'+(g.day===1?'夜幕降临，观星者查验一人。':'夜幕降临，行动在天亮后结算。')+'</p>';
  if(g.substitutions.length)body+='<p class="entry">'+g.substitutions.map(x=>'第'+x.day+'日 '+x.seat+' 号 '+esc(x.name)+' 转为本地托管').join('　')+'</p>';
  return body;
}
// 发言者公开。夜间统一由房主确认结算，避免按钮变化暴露模型席是否有技能。
function withModels(g){return g.players.some(p=>p.alive&&p.type==='model'&&(!g.speaker||g.speaker===p.seat))}
function managed(g){return g.players.some(p=>p.alive&&['agent','model'].includes(p.type))}
const selectable=g=>g.host&&!g.winner&&!g.busy&&!g.waiting;
const hiddenNight=g=>concealed&&g.phase==='night'&&g.self&&g.players[g.self.seat-1].alive;
function dock(g){
  const t=g.turn,paid=withModels(g);
  if(g.winner)return `<div class="row"><div><b>${winners[g.winner]}</b><small>身份与夜间行动已揭晓，可向上翻阅。</small></div><a href="/arena" class="primary">再来一局</a></div>`;
  if(!g.host)return '<p>正在旁观 · 等待房主推进对局</p>';
  if(g.busy)return '<p>本轮正在进行，正在等候行动回执…</p>';
  if(hiddenNight(g))
    return '<div class="row"><b>本夜信息已收起</b>'+button('hide','展开并继续','primary')+'</div>';
  if(t){
    if(t.kind==='speak')return `<form id="speech"><label for="say">轮到你发言</label>
      <div class="row"><textarea required rows="2" id="say" maxlength="160" placeholder="指出可疑的地方，或回应其他人的质疑…"></textarea><button class="primary">发言</button></div></form>`;
    return `<form id="choice"><b>${t.runoff?'加投 · ':''}选择${actions[t.kind]}对象</b>
    <div class="row"><div class="targets">${t.options.map(n=>'<label><input type="radio" required name="seat" value="'+n+'"><span>'+n+' 号</span></label>').join('')}</div>
    <button class="primary">确认${actions[t.kind]}</button></div></form>`;
  }
  if(g.waiting)return '<div class="row"><div><b>等待外接助手</b><small>每夜所有助手都要回应，包括静默回执。</small></div>'+button('manage','管理席位')+'</div>';
  const err=g.lastError||(g.uncertain?'上次模型调用结果未知，重试可能再次计费。':'');
  if(err)return '<div class="row"><div><b>本轮暂停</b><small>'+esc(err)+'</small></div>'+button('retry','确认重试','primary')+'</div>';
  const label=g.speaker?g.speaker+' 号发言':g.phase==='night'?'天亮':'公布票型';
  if(paid)return '<div class="row"><div><b>下一步 · '+label+'</b><small>仅调用本阶段需行动的模型，每席至多一次，可能计费。静默由本机处理。</small></div>'+button('paid','确认推进','primary')+'</div>';
  return '<div class="row"><div><b>'+(auto?'自动推进':'暂停中')+'</b><small>下一步 · '+label+'</small></div><div class="controls">'+button('step','单步')+button('auto',auto?'暂停':'自动推进','primary')+'</div></div>';
}
function render(g){
  const last=current, old=$('#feed'), y=old?.scrollTop||0;
  const locked=last?.stepId===g.stepId;
  const choice=locked&&$('#choice input:checked')?.value;
  const follow=!old||old.scrollHeight-old.scrollTop-old.clientHeight<55||!last||g.winner;
  const say=$('#say'), active=document.activeElement;
  const activeButton=active?.dataset.action;
  const original=locked&&say?{text:say.value,a:say.selectionStart,b:say.selectionEnd,focus:active===say}:null;
  current=g;
  document.title=phase(g)+' · 雾隐局';
  desk.innerHTML=`<div class="board-top row"><a href="/arena">← 对局大厅</a>
    <div class="controls">${g.host&&managed(g)&&!g.winner?button('manage','管理席位'):''}
    ${button('copy','复制旁观链接','plain')}</div></div>
  <div class="board">
   <aside><div class="mini"><h1>雾隐局${stamp}</h1></div>
     ${roleCard(g)}
     <div class="people">${seatList(g)}</div>
   </aside>
   <section id="game">
    <div class="row game-title"><h2>${day(g)} <span>·</span> ${phase(g)}</h2>
      <span>${g.players.filter(p=>p.alive).length} 人在场${g.winner?' · 复盘':''}</span></div>
    <div id="feed" tabindex="0" aria-label="公开发言和投票记录">${timeline(g)}</div>
    <div class="dock" aria-live="polite">${dock(g)}</div>
   </section>
  </div>`;
  const feed=$('#feed');
  feed.scrollTop=follow?feed.scrollHeight:y;
  if(choice){const radio=$('#choice input[value="'+choice+'"]');if(radio)radio.checked=true}
  if($('#say')){
    const field=$('#say');
    field.value=original?.text??draft();
    if(original?.focus){field.focus({preventScroll:true});field.setSelectionRange(original.a,original.b)}
  }
  if(activeButton&&!dialog.open)desk.querySelector('[data-action="'+activeButton+'"]')?.focus({preventScroll:true});
}
function draft(value){
  const k='mist:draft:'+current.id+':'+current.stepId;
  try{
    if(value===undefined)return sessionStorage.getItem(k)||'';
    if(value)sessionStorage.setItem(k,value);else sessionStorage.removeItem(k);
  }catch{return ''}
}
function schedule(){
  clearTimeout(timer);
  const g=current;
  if(!g||g.winner||busy)return;
  if(selectable(g)&&auto&&!hiddenNight(g)&&!withModels(g)&&!g.lastError&&!g.uncertain){
    timer=setTimeout(()=>document.hidden||dialog.open?schedule():send('step'),g.phase==='speak'?2300:1700);
  }else timer=setTimeout(()=>document.hidden?schedule():refresh(),2300);
}
async function refresh(force=false){
  if(!current||busy)return;
  const seq=route;busy=true;
  try{
    const next=await call('/api/arena?id='+current.id,access?.key);
    if(seq!==route)return;
    if(force||JSON.stringify(next)!==JSON.stringify(current))render(next);
  }catch(e){if(seq===route){auto=false;flash(e.message)}}
  finally{if(seq===route){busy=false;schedule()}}
}
async function send(action,fields={}){
  if(!current||!current.host||posting)return;
  if(busy){flash('局面正在更新，请稍后再试。');return}
  const seq=route,g=current;
  clearTimeout(timer);busy=posting=true;
  const payload={action,requestId:uuid(),id:g.id,stepId:g.stepId,...fields};
  const area=$('.dock');area.setAttribute('inert','');area.setAttribute('aria-busy','true');
  try{
    const next=await call('/api/arena',access.key,payload);
    if(seq!==route)return;
    if(action==='play'&&g.turn?.kind==='speak')draft('');
    render(next);
  }catch(e){
    if(seq!==route)return;
    auto=false;
    area.removeAttribute('inert');area.removeAttribute('aria-busy');
    flash(e.name==='Error'?e.message:'未收到回执，正在核对最新局面。');
    try{const latest=await call('/api/arena?id='+g.id,access.key);if(seq===route)render(latest)}
    catch{if(seq===route)render(g)}
  }finally{posting=false;if(seq===route){busy=false;schedule()}}
}
async function openPage(){
  const seq=++route;
  clearTimeout(timer);current=null;access=null;busy=false;auto=true;concealed=false;
  if(dialog.open)dialog.close();
  const parts=location.hash.slice(1).split('/');
  try{
    if(!parts[0]){
      const {games}=await call('/api/arena');
      if(seq===route)lobby(games);
      return;
    }
    const [how,id]=parts;
    if(!['play','watch'].includes(how)||!/^[0-9a-f-]{36}$/i.test(id))throw Error('对局链接不完整。');
    try{concealed=sessionStorage.getItem('mist:hide:'+id)==='1'}catch{}
    access=how==='play'?record(id):null;
    const game=await call('/api/arena?id='+id,access?.key);
    if(seq===route){render(game);schedule()}
  }catch(e){if(seq===route)desk.innerHTML='<p>'+esc(e.message)+'</p><a href="/arena">回大厅</a> '+button('refresh','重新读取')}
}
function manage(){
  const g=current;
  const seats=g.players.filter(p=>p.alive&&['agent','model'].includes(p.type));
  popup('管理席位','<p>外接助手用独立入场码加入，不能代替其他人投票。请把每个码只给对应助手。没有接入的席位可交给本地策略，接替后本局不能撤销。</p>'+
    seats.map(p=>'<div class="manage"><b>'+p.seat+' 号 · '+esc(p.name)+'</b><div class="controls">'+
      (p.type==='agent'?'<button data-action="invite" data-n="'+p.seat+'">复制入场码</button>':'')+
      '<button data-action="replace" data-n="'+p.seat+'">托管</button></div></div>').join('')+
      '<p class="help">在本机工程目录，把对应入场码设为该助手进程的 <code>AGENT_TABLE_GAME</code>，运行 <code>node arena-agent.mjs --wait</code>。无夜间技能时也需提交 <code>rest</code> 回执。</p><p role="status" id="copied"></p>');
}
async function copy(value){
  try{await navigator.clipboard.writeText(value);if(dialog.open)$('#copied').textContent='已复制。';else flash('已复制旁观链接。')}
  catch{popup('请手动复制','<textarea aria-label="复制内容" readonly>'+esc(value)+'</textarea>');content.querySelector('textarea').select()}
}
document.addEventListener('click',async e=>{
  const b=e.target.closest('[data-action]');if(!b||b.disabled)return;
  const act=b.dataset.action;
  if(act==='close')dialog.close();
  if(act==='rules')popup('雾隐局 · 玩法说明',$('#rules').innerHTML);
  if(act==='refresh')openPage();
  if(act==='human'||act==='bots'){mode=act;roster=preset(mode);updateSeats()}
  if(act==='setup')await setup(b.dataset.idx);
  if(act==='reset'){roster=preset(mode);dialog.close();updateSeats()}
  if(act==='save'){
    const v=Array.from(content.querySelectorAll('select'),s=>s.value);
    if(new Set(v.filter(x=>x.startsWith('model:'))).size!==v.filter(x=>x.startsWith('model:')).length){
      const err=content.querySelector('.help');err.textContent='同一个模型配置只能选择一次。';err.classList.add('error');return;
    }
    roster=v;mode=v.includes('human')?'human':'bots';dialog.close();updateSeats();
  }
  if(act==='start'){b.disabled=true;await create();b.disabled=false}
  if(!current)return;
  if(act==='copy')await copy(location.origin+'/arena#watch/'+current.id);
  if(act==='manage')manage();
  if(act==='invite')await copy(current.id+'.'+access.tokens[b.dataset.n]);
  if(act==='replace'){
    const n=Number(b.dataset.n);
    popup('确认托管 '+n+' 号？','<p>本地策略将接手剩余行动，原入场码失效。该席位的身份与已提交行动保留。</p><div class="row">'+button('close','取消')+'<button class="primary" data-action="replace-ok" data-n="'+n+'">确认托管</button></div>');
  }
  if(act==='replace-ok'){dialog.close();await send('takeover',{seat:Number(b.dataset.n)})}
  if(act==='hide'){
    concealed=!concealed;
    try{sessionStorage.setItem('mist:hide:'+current.id,concealed?'1':'0')}catch{}
    render(current);schedule();
  }
  if(act==='auto'){auto=!auto;render(current);schedule()}
  if(act==='step'){auto=false;await send('step')}
  if(act==='paid'||act==='retry')await send('step',{allowModels:true,retry:act==='retry'});
});
desk.addEventListener('input',e=>{if(e.target.id==='say')draft(e.target.value)});
desk.addEventListener('submit',e=>{
  e.preventDefault();
  const t=current?.turn;if(!t)return;
  if(t.kind==='speak'){
    const text=$('#say').value.trim();if(!text)return flash('请先填写发言。');
    send('play',{kind:t.kind,text});
  }else send('play',{kind:t.kind,target:Number(new FormData(e.target).get('seat'))});
});
roster=preset(mode);
window.addEventListener('hashchange',openPage);
openPage();
