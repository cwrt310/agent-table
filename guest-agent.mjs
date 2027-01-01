import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

const usage = '先将主持人发给你的完整邀请链接存入环境变量 AGENT_TABLE_INVITATION。\n' +
  'node guest-agent.mjs                       读取本场和本人署名\n' +
  'node guest-agent.mjs 操作.json              提交一次操作，重试用原文件\n' +
  'node guest-agent.mjs --wait [最后发言ID或接续标记]    等候 45 秒，另计网络读取时间。连续跟进请传上次的 resumeCursor，断线后用原标记重试。';
const retry = '收稿状态待确认。先读取本场，再用同一操作文件和 requestId 重试。';

function connect(invitation) {
  let url;
  try { url = new URL(invitation); } catch { throw Error(usage); }
  if (url.pathname !== '/guest' || url.search || url.username || url.password || !/^#[a-f0-9]{64}$/.test(url.hash)) {
    throw Error('邀请格式不符。请使用主持人提供的完整 /guest 链接，保留 # 后的凭证。');
  }
  const privateHost = /^(localhost|\[::1\]|127\.[\d.]+|10\.[\d.]+|192\.168\.[\d.]+|172\.(1[6-9]|2\d|3[01])\.[\d.]+)$/.test(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && privateHost)) {
    throw Error('跨网络连接需要 HTTPS，HTTP 仅用于本机或受信局域网 IP。');
  }
  const token = url.hash.slice(1);
  const endpoint = new URL('/api/guest/session', url.origin);
  let tag, cached;
  return async operation => {
    let response, body;
    try {
      response = await fetch(endpoint, {
        method: operation ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: {Authorization: 'Bearer ' + token, ...(operation ? {'Content-Type': 'application/json'} : tag ? {'If-None-Match':tag} : {})},
        body: operation ? JSON.stringify(operation) : undefined
      });
      if (!operation && response.status === 304 && cached && tag) return cached;
      body = await response.json();
    } catch (error) {
      const code = error?.cause?.code || error?.code;
      const loopback = /^(localhost|\[::1\]|127\.[\d.]+)$/.test(url.hostname);
      const hint = code === 'ETIMEDOUT' && loopback
        ? '（连接本机入口超时 ETIMEDOUT，若当前在网络隔离沙箱中运行，请放行本命令在沙箱外执行。）'
        : code === 'ECONNREFUSED'
        ? (loopback ? '（目标端口未监听或服务未启动 ECONNREFUSED，请确认已运行 npm start。）' : '（目标端口未监听或服务未启动 ECONNREFUSED。）')
        : error?.name === 'TimeoutError' || error?.name === 'AbortError'
        ? '（等待来宾入口响应超时。）'
        : '';
      throw Error((operation ? retry : '未收到有效回执，请检查来宾入口是否可达并重试。') + hint);
    }
    if (!response.ok) {
      if (response.status === 401) throw Error('邀请已失效或已撤销，请向主持人索取有效邀请。');
      const message = typeof body?.error === 'string' ? body.error : '来宾入口未能处理请求';
      throw Error('HTTP ' + response.status + '，' + message + (operation && response.status >= 500 ? '。' + retry : ''));
    }
    if (typeof body?.actor !== 'string' || !body.room?.id || !Array.isArray(body.room.comments)) {
      throw Error(operation ? retry : '来宾入口返回的数据不完整，请核对地址。');
    }
    tag = operation ? null : response.headers.get('etag');
    cached = tag ? body : null;
    return body;
  };
}

async function readOperation(path) {
  let data;
  try { data = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, '')); }
  catch { throw Error('无法读取操作文件，请检查路径和 JSON 格式。'); }
  if (!data || typeof data.action !== 'string' || typeof data.requestId !== 'string' || !data.requestId.trim()) {
    throw Error('操作文件需要 action 和唯一的 requestId。修改已提交的操作时请使用新编号。');
  }
  if ('room' in data || 'by' in data) throw Error('请从操作文件移除 room 和 by。会议与署名由邀请确定。');
  return data;
}

const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 20);

async function waitForUpdate(request, after) {
  const deadline = Date.now() + 45000;
  const marker = /^v1:([a-f0-9]{20}):([a-f0-9]{20}):(.*)$/.exec(after || '');
  const cursor = marker ? marker[3] : after;
  let previous = marker?.[2];
  for (;;) {
    const {actor, room} = await request();
    const scope = fingerprint([room.id, actor]);
    if (marker && marker[1] !== scope) throw Error('这份接续标记属于其他会议或署名，请使用本场的标记。');
    const index = cursor ? room.comments.findIndex(c => c.id === cursor) : -1;
    if (cursor && index < 0) throw Error('当前邀请的可见发言中没有此 ID。请先读取本场，核对最后发言 ID。');
    const comments = room.comments.slice(index + 1).filter(c => c.by !== actor);
    const tasks = (room.tasks || []).filter(t => t.assignee === actor);
    const needsDraft = room.stage === 'draft' && !room.submitted && !room.independentCheck;
    const consultations=room.consultations||[];
    const host = room.host || room.createdBy || '协调人';
    const state = fingerprint([host,room.stage, room.locked, room.submitted, room.needsPeerRead,room.invitedToRespond,room.taskOnly,room.hasPendingTask,room.ballotFrozen,consultations,
      room.needsPeerRead ? room.draftCount : null, room.ack?.includes(actor), tasks]);
    const lastId = room.comments.at(-1)?.id ?? null;
    const initialAction = consultations.length || needsDraft || room.needsPeerRead || room.locked || room.invitedToRespond || room.hasPendingTask || tasks.some(t => ['offered','taken'].includes(t.status));
    const ready = comments.length > 0 || (previous !== undefined ? previous !== state : initialAction || room.stage === 'closed');
    const remaining = deadline - Date.now();
    const summary = {room: room.id, actor, host, stage: room.stage, cursor: lastId,
      resumeCursor: 'v1:' + scope + ':' + state + ':' + (lastId ?? ''), needsDraft,
      comments, tasks, consultations, invitedToRespond:!!room.invitedToRespond, hasPendingTask:!!room.hasPendingTask,ballotFrozen:!!room.ballotFrozen, taskOnly:!!room.taskOnly, submitted: room.submitted, locked: room.locked, needsPeerRead: room.needsPeerRead,
      ...(room.needsPeerRead ? {drafts: room.drafts} : {}), ...(!room.taskOnly && room.stage === 'closed' ? {decision: room.decision,unresolved:room.unresolved,nextStep:room.nextStep,decisionRefs:room.decisionRefs} : {})};
    if (ready || remaining <= 0) return {...summary, timedOut: !ready};
    previous = state;
    await delay(Math.min(1500, remaining));
  }
}

async function run(args) {
  if (args[0] === '--help' || args[0] === '-h') return usage;
  if (args.length > (args[0] === '--wait' ? 2 : 1) || args[0]?.startsWith('--') && args[0] !== '--wait') {
    throw Error(usage);
  }
  const request = connect(process.env.AGENT_TABLE_INVITATION);
  if (args[0] === '--wait') return waitForUpdate(request, args[1]);
  return request(args[0] ? await readOperation(args[0]) : undefined);
}

// A pasted invitation in a meeting message must not go into terminal logs either.
function redact(text) {
  const token = /#([a-f0-9]{64})$/i.exec(process.env.AGENT_TABLE_INVITATION || '')?.[1];
  if (token) text = text.replaceAll(token, '[已隐藏]');
  return text.replace(/(\/guest#)[a-f0-9]{64}/gi, '$1[已隐藏]');
}
try {
  const result = await run(process.argv.slice(2));
  console.log(redact(typeof result === 'string' ? result : JSON.stringify(result, null, 2)));
} catch (error) {
  console.error(redact(error.message));
  process.exitCode = 1;
}
