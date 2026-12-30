import {readFile} from 'node:fs/promises'
import {request} from 'node:http'
import {setTimeout as delay} from 'node:timers/promises'

const usage = `node arena-agent.mjs [--wait | 操作.json]
将自己的座位邀请放在环境变量 AGENT_TABLE_GAME，AGENT_TABLE_PORT 默认 4781。
无参数读取本座视角。--wait 等到轮到自己、出局或终局，最多 45 秒。
操作文件只写 requestId（新 UUID）、当前 stepId、turn.kind 对应的 kind，
发言另填 text，其他行动填 turn.options 中的目标编号 target。
每夜都需回应。若 kind 为 rest，只写前三项，不加 target 或 text。重试用原文件。`
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
const ticket = (process.env.AGENT_TABLE_GAME ?? '').split('.')
const [id, key] = ticket
const port = process.env.AGENT_TABLE_PORT ?? '4781'

async function readPlay(file) {
  let op
  try {
    op = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
  } catch {
    throw Error('无法读取操作文件，请检查路径和 JSON 格式。')
  }
  if (!uuid(op?.requestId) || typeof op.stepId !== 'string' || !op.stepId.trim()) {
    throw Error('需要唯一的 requestId（UUID）和当前视角的 stepId。')
  }
  const {requestId, stepId, kind, text, target} = op
  const play = {action: 'play', id, requestId, stepId, kind}
  if (kind === 'rest') {
    if (Object.keys(op).length !== 3) throw Error('静默回执只写 requestId、stepId 和 kind。')
    return play
  }
  if (Object.keys(op).length !== 4) throw Error('操作只允许 requestId、stepId、kind 和 text 或 target。')
  if (kind === 'speak') {
    if (typeof text !== 'string' || !text.trim() || [...text.trim()].length > 160) throw Error('发言需要 1 至 160 个字。')
    return {...play, text}
  }
  if (!['vote', 'inspect', 'guard', 'attack'].includes(kind)) throw Error('请使用当前 turn.kind。')
  if (!Number.isInteger(target) || target < 1 || target > 6) throw Error('target 应为 turn.options 中的座位编号。')
  return {...play, target}
}

async function view(play, timeout = 8000) {
  const headers = {'X-Arena-Key': key}
  if (play) headers['Content-Type'] = 'application/json'
  let response, data
  try {
    // 只直连回环，不跟随重定向。超时时限包括读完响应正文。
    response = await new Promise((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1', port, agent: false, headers, signal: AbortSignal.timeout(timeout),
        method: play ? 'POST' : 'GET', path: play ? '/api/arena' : '/api/arena?id=' + id
      }, resolve)
      req.on('error', reject)
      req.end(play ? JSON.stringify(play) : undefined)
    })
    response.setEncoding('utf8')
    let body = ''
    for await (const chunk of response) body += chunk
    data = JSON.parse(body)
  } catch {
    throw Error(play ? '未收到有效回执，请先读取本座视角，重试时使用原文件。' : '读取失败，请检查本机游戏服务。')
  }
  if (response.statusCode >= 300 || data?.error) {
    throw Error(typeof data?.error === 'string' ? data.error : '游戏请求失败，HTTP ' + response.statusCode)
  }
  if (data?.id !== id || !data.self || !Array.isArray(data.players) ||
      !data.players.some(p => p?.seat === data.self.seat) || !('turn' in data)) {
    throw Error('未收到本局的座位视角，请检查邀请与服务版本。')
  }
  return data
}

async function run(args) {
  const [arg] = args
  if (args.length > 1 || arg === '' || (arg?.startsWith('-') && !['--wait', '-h', '--help'].includes(arg))) throw Error(usage)
  if (arg === '-h' || arg === '--help') return usage
  if (ticket.length !== 2 || !ticket.every(uuid)) throw Error('请将完整的座位邀请存入 AGENT_TABLE_GAME。')
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) throw Error('AGENT_TABLE_PORT 需为 1 至 65535 的端口号。')
  if (arg !== '--wait') return view(arg ? await readPlay(arg) : undefined)

  const deadline = performance.now() + 45000
  for (;;) {
    const latest = await view(null, Math.min(8000, Math.max(1, Math.floor(deadline - performance.now()))))
    if (latest.turn !== null || latest.phase === 'over' || !latest.players.find(p => p.seat === latest.self.seat).alive) return latest
    const remaining = deadline - performance.now()
    if (remaining <= 1500) return {...latest, timedOut: true}
    await delay(1500)
  }
}

let result
try {
  result = await run(process.argv.slice(2))
} catch (error) {
  result = {error: error.message}
  process.exitCode = 1
}
const output = typeof result === 'string' ? result : JSON.stringify(result, null, 2)
console.log(uuid(key) ? output.replace(new RegExp(key, 'gi'), '[已隐藏]') : output)
