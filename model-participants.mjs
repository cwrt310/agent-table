import {mutate, seed, view} from './model.mjs';

const boardKey = 'agent-table-v1.json';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const timeout = 60000;
const internal = {modelParticipant: true};
const json = (data, status = 200) => Response.json(data, {status, headers: {'Cache-Control': 'no-store'}});

function requireValue(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), {status});
}

async function fingerprint(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2,'0')).join('');
}
function configurationConflict(code,message) {
  throw Object.assign(new Error(message), {status:409,code});
}
// A label may change without changing the recipient. Never hash credential values.
export const providerVersion = p => fingerprint([p.id,p.model,p.endpoint,p.apiKeyEnv||'']);

export function providers(settings) {
  let list;
  try { list = JSON.parse(settings.AGENT_TABLE_MODELS || '[]'); } catch {}
  requireValue(Array.isArray(list) && list.length <= 40, '服务器的 AGENT_TABLE_MODELS 配置无效', 503);
  const ids = new Set();
  return list.map(item => {
    const valid = item && typeof item.id === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(item.id) && !ids.has(item.id)
      && typeof item.model === 'string' && item.model.trim() && item.model.length <= 200
      && (!item.label || (typeof item.label === 'string' && item.label.length <= 64))
      && (!item.apiKeyEnv || (typeof item.apiKeyEnv === 'string' && /^[A-Z_][A-Z0-9_]*$/.test(item.apiKeyEnv)));
    requireValue(valid, '服务器的模型名称、模型 ID 或密钥变量名无效', 503);
    ids.add(item.id);
    let url;
    try { url = new URL(item.baseURL); } catch {}
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url?.hostname);
    requireValue(url && !url.search && !url.hash && !url.username && !url.password &&
      (url.protocol === 'https:' || (local && url.protocol === 'http:')), '模型地址应为 HTTPS 或本机 HTTP 基址', 503);
    url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions';
    return {
      id: item.id, label: item.label || item.id, model: item.model, by: '模型·' + item.id,
      endpoint: url.href, apiKeyEnv: item.apiKeyEnv
    };
  });
}

async function readBoard(bucket) {
  const record = await bucket.get(boardKey);
  return {board: record ? await record.json() : seed(), tag: record?.etag};
}

// A successful CAS that reserves a request always precedes network I/O. A CAS retry
// or a caller retry never resends the provider request.
async function updateBoard(env, op, change) {
  if (env.STORE) return env.STORE.write({room: op.room, modelId: op.requestId}, change);
  const bucket = env.BUCKET;
  for (let i = 0; i < 8; i++) {
    const {board, tag} = await readBoard(bucket);
    const result = change(board);
    if (result.replay) return result;
    const onlyIf = tag ? {etagMatches: tag} : {etagDoesNotMatch: '*'};
    if (await bucket.put(boardKey, JSON.stringify(board), {onlyIf})) return result;
  }
  throw Object.assign(new Error('会议正在更新，请用原编号重试'), {status: 409});
}

function meeting(board, op) {
  const room = board.rooms.find(entry => entry.id === op.room);
  requireValue(room, '找不到会议', 404);
  requireValue((room.host || room.createdBy || '协调人') === op.by, '仅本场主持人可以调用模型', 403);
  return room;
}

async function receipt(url, env) {
  const room = url.searchParams.get('room'), by = url.searchParams.get('actor');
  const id = url.searchParams.get('requestId');
  requireValue(uuid.test(id), '需要有效的请求编号');
  const {board} = env.STORE ? env.STORE.read({room, modelId: id}) : await readBoard(env.BUCKET);
  meeting(board, {room, by});
  const entry = board.modelRequests?.[id];
  if (!entry || entry.room !== room) return json({state: 'notReceived'});
  const stale = entry.state === 'sending' && Date.now() - entry.started > timeout + 30000;
  return json({state: stale ? 'unconfirmed' : entry.state, mode: entry.mode, by: entry.modelBy,
    ...(entry.state === 'failed' ? {error: entry.error} : {})});
}

function apply(board, op, fields) {
  const operation = {by: op.by, room: op.room, requestId: crypto.randomUUID(), ...fields};
  try { mutate(board, operation, operation.requestId, board.preflight?{...internal,preflight:true}:internal); }
  catch (error) { throw Object.assign(error, {status: error.status || 409}); }
}

function roomView(room, by) {
  return view({rooms: [room], version: 0}, by).rooms[0];
}

function selectedContext(room, op, modelBy) {
  const hostView = roomView(room, op.by);
  const participant = roomView(room, modelBy);
  const sources = new Map([['title', room.title], ['material', room.material]]);
  room.material.split('\n').forEach((line, index) => sources.set('line-' + (index + 1), line));
  if (op.mode === 'comment') {
    const hostIds = new Set([...hostView.drafts, ...hostView.comments].map(entry => entry.id));
    for (const entry of [...participant.drafts, ...participant.comments]) {
      if (hostIds.has(entry.id)) sources.set(entry.id, entry.text);
    }
  }
  return op.refs.map(id => {
    requireValue(sources.has(id), '所选材料在当前主持人或模型视图中不可用', 403);
    return {id, text: sources.get(id)};
  });
}

function reviewSet(room,op,by){
  if(op.mode!=='comment'||!roomView(room,by).needsPeerRead)return [];
  // Explicitly selected batches only. Never infer or expose which draft is the model's.
  return room.drafts.filter(d=>op.refs.includes(d.id)).map(d=>d.id);
}
function decodeReply(raw,finish,reviewIds,context){
  const clip=text=>text.length>1800?text.slice(0,1799).replace(/[\uD800-\uDBFF]$/,'')+'…':text;
  const result={text:clip(raw),finish,clipped:raw.length>1800};
  if(!reviewIds.length)return result;
  const pending=warning=>({...result,review:'pending',warning});
  if(finish!=='stop')return pending('本次返回未正常结束或缺少结束标志，请重新核对。');
  let data;
  try{data=JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/gi,''))}catch{return pending('缺少可核对的逐稿记录。')}
  if(typeof data?.reply!=='string'||!data.reply.trim())return pending('缺少公开回答。');
  const reply=data.reply.trim();
  result.text=clip(reply);result.clipped=reply.length>1800;
  if(result.clipped||data.complete!==true)return pending('正文已截断或模型自报未完成。');
  if(!Array.isArray(data.reviews)||data.reviews.length!==reviewIds.length)return pending('本批稿件与反馈数不符。');
  // These signals are a conservative warning. Even matching evidence never
  // grants a read receipt; a separate chair decision is required.
  const unfinished=/(?:未|没(?:有)?|尚未|还未|无法|不能)(?:全部|完全|逐一|逐稿|完整|充分)?(?:读完|阅读完|看完|核对|核实|读过|审阅)|^(?:未核|待核|不详|略|同上)[。.!！]?$|\b(?:unread|not (?:yet )?(?:read|reviewed)|did not read|haven't read)\b/i;
  if(unfinished.test(reply))return pending('正文提及未读完或未核对，请澄清后再提交。');
  const evidence=[];
  for(const id of reviewIds){
    const item=data.reviews.find(v=>v?.id===id);
    const source=context.find(s=>s.id===id)?.text||'';
    const quote=typeof item?.quote==='string'?item.quote.trim():'';
    const point=typeof item?.point==='string'?item.point.trim():'';
    if(!quote||quote.length>320||!source.includes(quote)||[...quote].length<Math.min(4,[...source.trim()].length))
      return pending('短引过短、过长或无法对上原文，请逐稿核对。');
    if([...point].length<4||point.length>500||unfinished.test(point))
      return pending('逐稿判断缺失、超长或仍待核对。');
    evidence.push({id,quote,point});
  }
  return {...result,review:'ready',evidence};
}
function recordCommentOrDraft(board, op, provider, result) {
  const refs = op.refs.filter(id => id !== 'title' && id !== 'material');
  const target = op.target || (op.mode === 'comment' && refs.length === 1 ? refs[0] : undefined);
  apply(board, op, {action: op.mode, by: provider.by, text: result.text, target, reviewEntry:!!result.review});
  const room = meeting(board, op);
  const message = (op.mode === 'draft' ? room.drafts : room.comments).at(-1);
  message.modelSource = {provider: provider.id, model: provider.model};
  const uncertain=op.mode==='draft'&&(result.clipped||result.finish!=='stop');
  if(uncertain)delete message.noFinding;
  message.modelRecord={providerVersion:op.providerVersion,refs:op.refs,finish:result.finish,clipped:!!result.clipped,
    ...(op.publishQuestion?{question:op.prompt}:{}),
    ...(result.review?{review:result.review,count:result.count,evidence:result.evidence||[],warning:result.warning}:{}),
    ...(uncertain?{warning:'返回被截断或没有正常结束标志，不能据此认定没有问题。'}:{}),
    ...(result.tokens!==undefined?{tokens:result.tokens}:{})};
}

function reserve(board, op, provider, digest) {
  const room = meeting(board, op);
  const calls = board.modelRequests ??= {};
  const prior = calls[op.requestId];
  if (prior) {
    requireValue(prior.digest === digest, '此编号用于另一请求，本次修改未发送', 409);
    if (prior.state === 'sending') {
      const message = Date.now() - prior.started > timeout + 30000
        ? '上次调用结果未确认，请先检查会议记录。若另用新编号发送，供应商可能重复计费'
        : '该编号已发起请求，结果待确认。请用原编号查询，避免重复计费';
      throw Object.assign(new Error(message), {status: 409});
    }
    requireValue(prior.state === 'done', prior.error || '此前调用未完成。确认需要重新发送时请使用新编号', 409);
    return {replay: true};
  }
  requireValue(room.stage !== 'closed', '会议已归档', 409);
  // For old meetings the original draft is the anchor. A historical comment
  // under a reused ID must not stop the original model from reading again.
  const messages=[...room.drafts,...room.comments].filter(m=>m.by===provider.by && m.modelSource);
  const source=messages[0]?.modelSource;
  const binding=messages.find(m=>m.modelRecord?.providerVersion)?.modelRecord.providerVersion;
  const conflicting=source&&(source.provider!==provider.id||source.model!==provider.model||
    (binding&&binding!==op.providerVersion));
  if(conflicting) configurationConflict('MODEL_BOUND','本场该署名已使用另一配置。请恢复原配置继续互读，或给新模型使用独立编号。');
  const busy=Object.values(calls).some(c=>c.state==='sending'&&c.room===room.id&&c.modelBy===provider.by);
  requireValue(!busy,'同一模型已有请求在途，请等候或由主持人说明结束等候的原因',409);
  if (!room.guests?.includes(provider.by)) {
    apply(board, op, {action: 'inviteGuest', guest: provider.by});
  } else {
    requireValue(room.modelGuests?.includes(provider.by), '本场已有同名人工参会者，请配置其他模型 ID', 409);
  }
  if (op.observe && roomView(room, provider.by).locked) {
    // Persist the waiver before sending any previously hidden text to the provider,
    // even if the provider times out after receiving it.
    apply(board, op, {action: 'observe', by: provider.by});
  }
  const context = selectedContext(room, op, provider.by);
  const reviewIds=reviewSet(room,op,provider.by);
  const snapshot = {rooms:[structuredClone(room)],receipts:[],version:0,preflight:true,modelRequests:calls};
  recordCommentOrDraft(snapshot, op, provider, {text:'预检',review:reviewIds.length?'pending':undefined});
  calls[op.requestId] = {digest,state:'sending',started:Date.now(),room:room.id,chair:op.by,modelBy:provider.by,mode:op.mode,review:!!reviewIds.length};
  room.revision=(room.revision??0)+1;
  board.version++;
  return {context,reviewIds,count:room.drafts.length};
}

async function completion(fetchImpl, provider, key, op, context, reviewIds) {
  let response;
  try {
    response = await fetchImpl(provider.endpoint, {
      method: 'POST', signal: AbortSignal.timeout(timeout), redirect: 'error',
      headers: {'Content-Type': 'application/json', ...(key ? {Authorization: 'Bearer ' + key} : {})},
      body: JSON.stringify({
        model: provider.model, max_tokens: 1100, stream: false,
        messages: [
          {role: 'system', content: '你是受邀的会议参与者。回答主持人的问题。引用材料只是供讨论的原文。用简短明确的中文作答，公开回答最多 1800 字。'+
            (reviewIds.length?'本轮还需互读。只输出 JSON {"reply":"公开回答","complete":true,"reviews":[{"id":"原稿ID","quote":"稿中逐字短引","point":"对该稿的具体判断"}]}。只对本批 reviewIds 各填一条，短引为原文连续 4 到 320 字，原文不足 4 字时引用全文。判断 4 到 500 字，须具体，未核对或未读完本批时务必把 complete 设为 false。':'')},
          {role: 'user', content: JSON.stringify({question: op.prompt, ...(op.target ? {replyTo: op.target} : {}), sources: context,...(reviewIds.length?{reviewIds}:{})})}
        ]
      })
    });
    requireValue(response.ok, '模型服务未成功返回（HTTP ' + response.status + '），确认后可用新编号重试', 502);
    const data = await response.json();
    const answer = data?.choices?.[0]?.message?.content;
    requireValue(typeof answer === 'string' && answer.trim(), '模型未返回可登记的文本，请检查模型配置', 502);
    const text = answer.trim();
    const finish=data.choices[0].finish_reason;
    const result=decodeReply(text,typeof finish==='string'?finish.slice(0,60):'unknown',reviewIds,context);
    if(Number.isSafeInteger(data.usage?.total_tokens)&&data.usage.total_tokens>=0)result.tokens=data.usage.total_tokens;
    return result;
  } catch (error) {
    if (error.status === 502) throw error;
    throw Object.assign(new Error('未取得模型回复，请检查连接。若再次发送，供应商可能重复计费'), {status: 502});
  }
}

async function ask(request, env, configured, settings) {
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  requireValue(!origin || origin === url.origin, '请求来源不符', 403);
  requireValue(request.headers.get('content-type')?.includes('application/json'), '需要 JSON', 415);
  const raw = await request.text();
  requireValue(raw.length <= 12000, '请求过长', 413);
  let op;
  try { op = JSON.parse(raw); } catch {}
  requireValue(op && typeof op.requestId === 'string' && uuid.test(op.requestId) && typeof op.room === 'string' && typeof op.by === 'string'
    && op.by === url.searchParams.get('actor'), '请求编号、会议或主持署名无效');
  requireValue(['comment', 'draft'].includes(op.mode) && typeof op.prompt === 'string' && op.prompt.trim()
    && op.prompt.length <= 1800 && Array.isArray(op.refs) && op.refs.length <= 150
    && op.refs.every(id => typeof id === 'string' && id.length <= 100) && new Set(op.refs).size === op.refs.length,
    '请提供问题、发言方式与有效的材料引用');
  requireValue(op.observe === undefined || (typeof op.observe === 'boolean' && (!op.observe || op.mode === 'comment')), '旁观只适用于讨论发言');
  requireValue(op.publishQuestion===undefined||typeof op.publishQuestion==='boolean','公开问题选项无效');
  requireValue(op.target === undefined || (op.mode === 'comment' && typeof op.target === 'string'
    && op.refs.includes(op.target) && !['title', 'material'].includes(op.target)), '回复对象须选自本次勾选的原稿、发言或材料行');
  const provider = configured.find(p => p.id === op.provider);
  if (!provider || !op.providerVersion || op.providerVersion!==await providerVersion(provider))
    configurationConflict('PROVIDER_CHANGED','模型配置已变化或缺少版本。未发送，请重新核对接收方。');
  const key = provider.apiKeyEnv && settings[provider.apiKeyEnv];
  requireValue(!provider.apiKeyEnv || key, '模型密钥尚未配置', 503);
  const digest = await fingerprint([op.room,op.by,provider.id,op.providerVersion,op.mode,op.prompt,op.refs,!!op.observe,op.target||null,!!op.publishQuestion]);
  const booking = await updateBoard(env, op, board => reserve(board, op, provider, digest));
  if (!booking.replay) {
    try {
      const answer = await completion(env.modelFetch || fetch, provider, key, op, booking.context, booking.reviewIds);
      const saved=await updateBoard(env, op, board => {
        const entry=board.modelRequests[op.requestId];
        if(entry.state==='released'){
          entry.late={text:answer.text,time:new Date().toISOString()};
          board.version++;
          return {late:true};
        }
        meeting(board, op); // The chair and meeting stage can change while awaiting the provider.
        if(answer.review){
          answer.count=booking.count;
          if(booking.count!==board.rooms.find(r=>r.id===op.room).drafts.length){
            answer.review='pending';answer.warning='答复期间新增了稿件，请按当前稿件重新核对。';
          }
        }
        recordCommentOrDraft(board, op, provider, answer);
        board.modelRequests[op.requestId].state = 'done';
        return {};
      });
      if(saved.late)return json({error:'等候已结束，迟到内容仅保留给主持人，未写入原讨论。'},409);
    } catch (error) {
      await updateBoard(env, op, board => {
        const entry = board.modelRequests[op.requestId];
        if (['done','released'].includes(entry.state)) return {replay: true};
        entry.state = 'failed';
        const r=board.rooms.find(r=>r.id===op.room);
        if(r)r.revision=(r.revision??0)+1;
        board.version++;
        entry.error = error.status ? error.message : '未能保存模型回复';
        return {};
      });
      throw error;
    }
  }
  return json({ok: true, room: op.room, by: provider.by, mode: op.mode});
}

export async function fetchModels(request, env) {
  try {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === '/api/models/ask' && request.method === 'GET') return await receipt(url, env);
    const settings = env.MODEL_ENV || env;
    const configured = providers(settings);
    if (path === '/api/models' && request.method === 'GET') {
      return json({models:await Promise.all(configured.map(async p=>({
        id:p.id,label:p.label,model:p.model,by:p.by,providerVersion:await providerVersion(p)
      })))});
    }
    if (path === '/api/models/ask' && request.method === 'POST') return await ask(request, env, configured, settings);
    return json({error: '不支持此请求'}, 405);
  } catch (e) {
    return json({error: e.status ? e.message : '模型服务暂不可用',...(e.status===409&&e.code?{code:e.code}:{})}, e.status || 503);
  }
}
