const roles = ['shadow', 'shadow', 'seer', 'guard', 'villager', 'villager']
const types = ['human', 'bot', 'agent', 'model']
const seatsOf = players => players.map(p => p.seat)
const alive = state => state.players.filter(p => p.alive)
const shadow = p => p.role === 'shadow'

export function newGame(seats) {
  if (!Array.isArray(seats) || seats.length !== roles.length) throw Error('雾隐局需要六个座位')
  const deck = [...roles]
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[deck[i], deck[j]] = [deck[j], deck[i]]
  }
  const players = Array.from(seats, (p, i) => {
    if (typeof p?.name !== 'string' || !p.name.trim() || !types.includes(p.type)) {
      throw Error(`请检查 ${i + 1} 号的名字和参与方式`)
    }
    return { seat: i + 1, name: p.name.trim(), type: p.type, alive: true, role: deck[i] }
  })
  return { players, day: 1, phase: 'night', order: [], targets: [], actions: [], events: [], replay: [], winner: null }
}

// 私人记录只取已结算的夜晚。本轮其他人先行动，不改变自己能看见的内容。
function privateInfo(s, p) {
  const { seat, role } = p
  const allies = shadow(p) ? seatsOf(s.players.filter(q => shadow(q) && q !== p)) : []
  const checks = s.replay.filter(a => a.seat === seat && a.kind === 'inspect')
    .map(({ day, target }) => ({ day, target, shadow: shadow(s.players[target - 1]) }))
  const info = { seat, role, allies, checks }
  const guard = s.replay.findLast(a => a.seat === seat && a.kind === 'guard')
  if (guard) info.lastGuard = guard.target
  return info
}

function turnFor(s, p) {
  if (!p?.alive || s.phase === 'over' || s.actions.some(a => a.seat === p.seat)) return null
  const turn = (kind, options) => ({ kind, options, runoff: s.targets.length > 0 })
  if (s.phase === 'speak') return s.order[0] === p.seat ? turn('speak', []) : null
  const live = alive(s)
  const others = seat => seat !== p.seat
  if (s.phase === 'vote') return turn('vote', (s.targets.length ? s.targets : seatsOf(live)).filter(others))
  // 助手逐席报到。模型席也占一次统一结算，静默由本机代交，避免提前天亮泄露身份。
  const rest = p.type === 'agent' || p.type === 'model' ? turn('rest', []) : null
  if (p.role === 'seer') {
    const { checks } = privateInfo(s, p)
    const options = seatsOf(live).filter(others).filter(n => !checks.some(c => c.target === n))
    return options.length ? turn('inspect', options) : rest
  }
  if (s.day === 1) return rest
  if (p.role === 'guard') {
    const { lastGuard } = privateInfo(s, p)
    return turn('guard', seatsOf(live).filter(n => n !== lastGuard))
  }
  const team = live.filter(shadow)
  if (p === team[(s.day - 2) % team.length]) return turn('attack', seatsOf(live.filter(q => !shadow(q))))
  return rest
}

export function pending(s) {
  return seatsOf(s.players.filter(p => turnFor(s, p)))
}

export function project(s, seat = 0) {
  const p = s.players.find(q => q.seat === seat)
  const over = s.phase === 'over'
  return structuredClone({
    day: s.day, phase: s.phase, events: s.events,
    players: s.players.map(({ seat, name, type, alive, role }) =>
      alive && !over ? { seat, name, type, alive } : { seat, name, type, alive, role }),
    self: p ? privateInfo(s, p) : null, turn: turnFor(s, p),
    speaker: s.order[0] ?? null, runoff: s.targets.length > 0, targets: s.targets,
    winner: s.winner, replay: over ? s.replay : []
  })
}

function eliminate(s, seat, reason) {
  const p = s.players[seat - 1]
  p.alive = false
  s.events.push({ day: s.day, type: 'out', seat, role: p.role, reason })
}

function finish(s, endOfDay) {
  const live = alive(s)
  const count = live.filter(shadow).length
  if (!count) s.winner = 'good'
  else if (count * 2 >= live.length) s.winner = 'shadow'
  else if (endOfDay && s.day === 5) s.winner = 'draw'
  if (s.winner) s.phase = 'over'
  return !!s.winner
}

function dawn(s, actions) {
  s.replay.push(...actions)
  const attack = actions.find(a => a.kind === 'attack')
  const guard = actions.find(a => a.kind === 'guard')
  if (attack && attack.target !== guard?.target) eliminate(s, attack.target, 'attack')
  else s.events.push({ day: s.day, type: 'peace' })
  if (finish(s, false)) return
  s.phase = 'speak'
  const seats = seatsOf(alive(s))
  s.order = [...seats.filter(n => n >= s.day), ...seats.filter(n => n < s.day)]
}

function countVotes(s, actions) {
  const votes = actions.map(({ seat, target }) => ({ seat, target }))
  const runoff = s.targets.length > 0
  s.events.push({ day: s.day, type: 'vote', votes, runoff })
  const counts = Array(7).fill(0)
  for (const { target } of votes) counts[target]++
  const max = Math.max(...counts)
  const targets = seatsOf(alive(s)).filter(n => counts[n] === max)
  if (targets.length === 1) eliminate(s, targets[0], 'vote')
  else if (!runoff) {
    s.events.push({ day: s.day, type: 'tie', targets })
    s.targets = targets
    return
  } else s.events.push({ day: s.day, type: 'skip', targets })
  s.targets = []
  if (finish(s, true)) return
  s.phase = 'night'
  s.day++
}

function settle(s) {
  if (pending(s).length) return
  // 整轮收齐再公布，按座位号记录。静默回执不属于夜间技能。
  const actions = s.actions.splice(0).filter(a => a.kind !== 'rest').sort((a, b) => a.seat - b.seat)
  if (s.phase === 'night') dawn(s, actions)
  else countVotes(s, actions)
}

export function takeover(s, seat) {
  const p = s.players.find(p => p.seat === seat)
  if (s.phase === 'over' || !p?.alive || !['agent', 'model'].includes(p.type)) throw Error('该席位不可托管')
  p.type = 'bot'
  // 已交行动继续有效。仅剩该席的静默回执时，现在就可结算。
  if (s.phase === 'night') settle(s)
}

export function move(s, seat, op) {
  const turn = turnFor(s, s.players.find(p => p.seat === seat))
  if (!turn) throw Error('当前无需该座位行动')
  if (turn.kind !== op?.kind) throw Error('行动与当前回合不符')
  const { day } = s
  if (turn.kind === 'speak') {
    const text = typeof op.text === 'string' ? op.text.trim() : ''
    if (!text || [...text].length > 160) throw Error('发言需要 1 至 160 个字')
    s.events.push({ day, type: 'speech', seat, text })
    s.order.shift()
    if (!s.order.length) s.phase = 'vote'
    return
  }
  if (turn.kind === 'rest') {
    if (op.target !== undefined || op.text !== undefined) throw Error('静默回执无需目标或发言')
    s.actions.push({ day, seat, kind: 'rest' })
  } else {
    if (!turn.options.includes(op.target)) throw Error('请选择本轮允许的目标座位')
    s.actions.push({ day, seat, kind: turn.kind, target: op.target })
  }
  settle(s)
}
