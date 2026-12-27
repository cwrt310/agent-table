import {mutate, seed, tracks, view} from './model.mjs';

const boardKey = 'agent-table-v1.json';
const inviteLifetime = 7 * 24 * 60 * 60 * 1000;
const guestActions = new Map(Object.entries({
  draft: ['text'], observe: [], peerRead: ['count'], comment: ['text', 'target'],
  raiseIssue: ['title', 'source'], vote: ['choice', 'reason','count'], updateTask: ['task', 'status', 'text','previousSubmission'], ack: []
}));

class GuestError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}
function requireValue(condition, status, message) {
  if (!condition) throw new GuestError(status, message);
}
function respond(body, status = 200, tag) {
  const headers = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer'};
  if(tag){headers.ETag=tag;headers.Vary='Authorization'}
  if(status===304)return new Response(null,{status,headers});
  if (status === 401) headers['WWW-Authenticate'] = 'Bearer realm="meeting"';
  return Response.json(body, {status, headers});
}
function hex(bytes) { return Array.from(bytes, x => x.toString(16).padStart(2, '0')).join(''); }
async function digest(text) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
}
function equalHash(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function publicInvite({id, room, guest, kind, createdAt, expiresAt, revokedAt,task}) {
  return {id, room, guest, kind, createdAt, expiresAt, revokedAt,...(task?{task}:{})};
}
function active(invite) {
  return !invite.revokedAt && Date.parse(invite.expiresAt) > Date.now();
}
function participantView(board, room, actor) {
  const visible = view({version: board.version, rooms: [room],modelRequests:board.modelRequests}, actor).rooms[0];
  // Explicit fields keep future host-only metadata out of the external response.
  const fields = ['id', 'title', 'material', 'host', 'createdBy', 'created', 'stage', 'purpose', 'exercise',
    'guests', 'independentCheck', 'requirePeerRead', 'needsPeerRead', 'pendingPeerCount',
    'draftCount', 'revealThreshold', 'locked', 'submitted', 'ballotFrozen', 'drafts',
    'comments', 'issues', 'tasks', 'votes', 'ack', 'confirmed', 'decision', 'decisionBy'];
  fields.push('consultations','invitedToRespond','hasPendingTask','draftInFlight','modelChecks');
  if (room.stage === 'closed') fields.push('archivedIssues','unresolved','nextStep','decisionRefs','lastFollowup','confirmation','releases');
  return {actor, room: Object.fromEntries(fields.filter(f => Object.hasOwn(visible, f)).map(f => [f, visible[f]]))};
}
async function jsonInput(req) {
  requireValue(req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json', 415, '需要 JSON');
  const raw = await req.text();
  requireValue(raw.length <= 12000, 413, '内容过长');
  let body;
  try { body = JSON.parse(raw); } catch { throw new GuestError(400, 'JSON 格式错误'); }
  requireValue(body && typeof body === 'object' && !Array.isArray(body), 400, '需要 JSON 对象');
  return body;
}
function checkGuestName(name) {
  requireValue(typeof name === 'string' && name.trim() && name.trim().length <= 64 &&
    !/[\u0000-\u001f\u007f]/.test(name), 400, '请填写 1 至 64 字的来宾署名');
  const guest = name.trim();
  requireValue(!tracks.includes(guest) && guest !== '本人' && !guest.startsWith('模型·') &&
    guest !== 'prototype' && !Object.hasOwn(Object.prototype, guest), 400, '请为来宾选择独立的署名');
  return guest;
}
function manage(board, url, input, credential) {
  const room = board.rooms.find(r => r.id === (input ? input.room : url.searchParams.get('room')));
  requireValue(room, 404, '未找到会议');
  const by = input ? input.by : url.searchParams.get('actor');
  requireValue(by === (room.host || room.createdBy || '协调人'), 403, '由本场主持人管理邀请');
  const invites = board.guestInvites || [];
  if (!input) return {body: {invites: invites.filter(i => i.room === room.id).map(publicInvite)}};
  if (input.action === 'revoke') {
    const invite = invites.find(i => i.id === input.id && i.room === room.id);
    requireValue(invite, 404, '本场没有这份邀请');
    const changed = !invite.revokedAt;
    invite.revokedAt ??= new Date().toISOString();
    if (changed) {board.version++;room.revision=(room.revision??0)+1}
    return {body: {invite: publicInvite(invite)}, changed, status: 200};
  }
  const renew=input.action==='renewTask';
  requireValue(input.action === 'issue'||renew, 400, '未知邀请操作');
  requireValue(renew?room.stage==='closed':room.stage!=='closed',409,'归档后仅限续签原有任务');
  const guest = checkGuestName(input.guest);
  requireValue(['human', 'agent'].includes(input.kind), 400, '请选择人类来宾或外部助手');
  if(renew){
    const prior=invites.find(i=>i.id===input.previous&&i.room===room.id&&!i.task&&i.guest===guest&&i.kind===input.kind);
    const task=room.tasks?.find(t=>t.id===input.task);
    requireValue(prior&&!active(prior)&&task&&task.assignee===guest&&['offered','taken','submitted'].includes(task.status),409,'仅可向原来宾续签本人待处理的任务');
  }
  requireValue(!invites.some(i => i.room === room.id && i.guest === guest && active(i)&&(!renew||!i.task||i.task===input.task)), 409, '该署名已有有效邀请，请先撤销旧链接');
  const members = room.guests ??= [];
  requireValue(!members.includes(guest) || input.claimExisting === true, 409, '此署名已在本场，须明确确认授权其原有参与身份');
  const {token, tokenHash} = credential;
  const now = Date.now();
  const invite = {id: crypto.randomUUID(), room: room.id, guest, kind: input.kind,
    createdAt: new Date(now).toISOString(), expiresAt: new Date(now + inviteLifetime).toISOString(),
    revokedAt: null, tokenHash,...(renew?{task:input.task}:{})};
  (board.guestInvites ??= []).push(invite);
  if (!members.includes(guest)) members.push(guest);
  room.revision=(room.revision??0)+1;
  board.version++;
  return {body: {invite: publicInvite(invite), token}, changed: true, status: 201};
}
function findInvite(board, hash) {
  return board.guestInvites?.find(i => equalHash(i.tokenHash, hash));
}
// Field order is part of the receipt signature used by existing invitations.
async function prepareOperation({room, guest}, input) {
  const requestId = 'guest-' + await digest(JSON.stringify([room, guest, input.requestId]));
  const op = {action: input.action, room, by: guest, requestId};
  for (const field of guestActions.get(input.action) || []) if (input[field] != null) op[field] = input[field];
  return {op, signature: await digest(JSON.stringify(op))};
}
function participate(board, hash, input, prepared) {
  const invite = findInvite(board, hash);
  requireValue(invite && active(invite), 401, '邀请无效、已撤销或已过期');
  const room = board.rooms.find(r => r.id === invite.room);
  requireValue(room?.guests?.includes(invite.guest), 401, '该邀请的参与身份已不可用');
  if(invite.task){
    requireValue(room.stage==='closed'&&room.tasks?.some(t=>t.id===invite.task&&t.assignee===invite.guest),403,'原任务已变化');
    requireValue(!input||(input.action==='updateTask'&&input.task===invite.task),403,'此链接仅能处理指定任务');
  }
  let changed = false;
  if (input) {
    const fields = guestActions.get(input.action);
    requireValue(fields, 403, '外部参与者没有该操作权限');
    const permitted = ['action', 'requestId', ...fields];
    requireValue(Object.keys(input).every(k => permitted.includes(k)), 400, '操作包含多余参数；会议与署名由邀请确定');
    requireValue(typeof input.requestId === 'string' && input.requestId.trim() && input.requestId.length <= 80, 400, '请提供稳定的请求编号');
    for (const field of fields) {
      const value = input[field];
      if (value != null) requireValue(field === 'count' ? Number.isInteger(value) : typeof value === 'string', 400, '操作参数格式错误');
    }
    const {op, signature} = prepared;
    requireValue(op.room === room.id && op.by === invite.guest, 401, '邀请的参与身份已变化');
    try { changed = mutate(board, op, signature); }
    catch (e) { throw new GuestError(e.status || 400, e.message, e.code); }
  }
  const result=invite.task?{actor:invite.guest,room:{
    id:room.id,title:'单项任务',host:room.host||room.createdBy||'协调人',stage:'closed',taskOnly:true,
    material:'',drafts:[],comments:[],issues:[],votes:[],ack:[],tasks:room.tasks.filter(t=>t.id===invite.task&&t.assignee===invite.guest)
  }}:participantView(board,room,invite.guest);
  return {body: {...result, inviteId: invite.id}, changed, status: 200};
}

async function readBucket(bucket) {
  const stored = await bucket.get(boardKey);
  return {board: stored ? await stored.json() : seed(), stored};
}

export async function fetchGuest(request, env, {management = false} = {}) {
  try {
    const url = new URL(request.url);
    const admin = url.pathname === '/api/guest/invites' && management;
    requireValue(admin || url.pathname === '/api/guest/session', 404, '未找到入口');
    requireValue(['GET', 'POST'].includes(request.method), 405, '仅支持 GET 和 POST');
    const origin = request.headers.get('Origin');
    requireValue(!origin || origin === url.origin, 403, '请求来源不符');
    let hash;
    if (!admin) {
      const auth = /^Bearer ([a-f0-9]{64})$/i.exec(request.headers.get('Authorization') || '');
      requireValue(auth && !url.search, auth ? 400 : 401, auth ? '邀请接口不接受查询参数' : '请使用邀请凭证');
      hash = await digest(auth[1]);
    }
    const input = request.method === 'POST' ? await jsonInput(request) : null;
    let room, credential, prepared;
    if (admin) {
      room = input ? input.room : url.searchParams.get('room');
      requireValue(typeof room === 'string' && room, 404, '未找到会议');
      if (input?.action === 'issue' || input?.action === 'renewTask') {
        const token = hex(crypto.getRandomValues(new Uint8Array(32)));
        credential = {token, tokenHash: await digest(token)};
      }
    } else if (env.STORE || input) {
      // This lookup only routes the request. Recheck authorization in the fresh snapshot below.
      const identity = env.STORE ? await env.STORE.invite(hash) : findInvite((await readBucket(env.BUCKET)).board, hash);
      requireValue(identity, 401, '邀请无效、已撤销或已过期');
      room = identity.room;
      if (input) prepared = await prepareOperation(identity, input);
    }
    const apply = board => admin ? manage(board, url, input, credential) : participate(board, hash, input, prepared);
    // Validate the invitation on every read, including expiry with no writes.
    // A change outside this invitation's visible projection must not invalidate it.
    const reply = async result => {
      if(admin||input)return respond(result.body,result.status);
      const tag='W/"guest-'+await digest(JSON.stringify(result.body))+'"';
      return respond(result.body,request.headers.get('If-None-Match')===tag?304:200,tag);
    };
    if (env.STORE) {
      const scope = admin ? {room, invites: true} : {room, guestHash: hash};
      const result = input
        ? await env.STORE.write({...scope, requestId: prepared?.op.requestId}, apply)
        : apply((await env.STORE.read(scope)).board);
      return await reply(result);
    }
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 2 ** attempt + Math.random() * 8));
      const {stored, board} = await readBucket(env.BUCKET);
      const result = apply(board);
      if (!result.changed) return await reply(result);
      const onlyIf = stored ? {etagMatches: stored.etag} : {etagDoesNotMatch: '*'};
      if (await env.BUCKET.put(boardKey, JSON.stringify(board), {onlyIf})) return respond(result.body, result.status);
    }
    return respond({error: '同时更新较多，请用原请求编号重试'}, 409);
  } catch (e) {
    return e instanceof GuestError ? respond({error: e.message,code:e.code}, e.status) : respond({error: '共享存储暂不可用'}, 503);
  }
}
