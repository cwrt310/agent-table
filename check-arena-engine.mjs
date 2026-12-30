import test from 'node:test'
import assert from 'node:assert/strict'
import { newGame, pending, project, move, takeover } from './arena-engine.mjs'

const seats = ['human', 'agent', 'model', 'bot', 'bot', 'bot'].map((type, i) => ({ name: `玩家${i + 1}`, type }))
const roles = ['shadow', 'shadow', 'seer', 'guard', 'villager', 'villager']
const ballot = [2, 1, 1, 1, 2, 2]
const act = (s, seat, kind, target) => move(s, seat, { kind, target })

function firstNight() {
  const s = newGame(seats)
  s.players.forEach((p, i) => { p.role = roles[i] })
  return s
}

function fixture() {
  const s = firstNight()
  act(s, 3, 'inspect', 1)
  move(s, 2, { kind: 'rest' })
  return s
}

function reject(s, seat, op) {
  const before = structuredClone(s)
  assert.throws(() => move(s, seat, op), /[\u4e00-\u9fff]/u)
  assert.deepEqual(s, before)
}

function speeches(s) {
  const order = []
  while (s.phase === 'speak') {
    const seat = project(s).speaker
    assert.deepEqual(pending(s), [seat])
    order.push(seat)
    move(s, seat, { kind: 'speak', text: '  观察一下  ' })
    assert.equal(s.events.at(-1).text, '观察一下')
  }
  assert.equal(s.phase, 'vote')
  return order
}

function vote(s, target) {
  for (const seat of pending(s).reverse()) {
    const options = project(s, seat).turn.options
    assert.ok(!options.includes(seat))
    act(s, seat, 'vote', target ? (seat === target ? options[0] : target) : ballot[seat - 1])
  }
}

test('六人发牌，投影无内部引用，只有观星者能在第一夜查验', () => {
  assert.throws(() => newGame(seats.slice(1)))
  assert.throws(() => newGame(Array(6)))
  const s = newGame(seats)
  assert.deepEqual(s.players.map(p => p.role).sort(), [...roles].sort())
  const view = project(s)
  assert.deepEqual(view.players, seats.map((p, i) => ({ ...p, seat: i + 1, alive: true })))
  assert.equal(view.self, null)
  assert.equal(view.turn, null)
  assert.deepEqual(view.replay, [])
  view.players[0].alive = false
  view.events.push({})
  assert.equal(s.players[0].alive, true)
  assert.deepEqual(s.events, [])
  const seer = s.players.find(p => p.role === 'seer').seat
  assert.deepEqual(pending(s), [...new Set([seer, 2, 3])].sort())
  assert.ok(!project(s, seer).turn.options.includes(seer))
  reject(s, seer, { kind: 'inspect', target: seer })
  reject(s, 0, { kind: 'inspect', target: 1 })
  assert.deepEqual(project(fixture(), 1).self.allies, [2])
  assert.deepEqual(project(fixture(), 3).self.checks, [{ day: 1, target: 1, shadow: true }])
})

test('孤立助手首夜无论身份都要回应，已交技能与静默回执不再重复索取', () => {
  const s = firstNight()
  const observer = project(s)
  assert.deepEqual(project(s, 2).turn, { kind: 'rest', options: [], runoff: false })
  reject(s, 2, { kind: 'rest', target: 1 })
  reject(s, 3, { kind: 'rest' })
  const swapped = structuredClone(s)
  swapped.players[1].role = 'seer'
  swapped.players[2].role = 'shadow'
  assert.deepEqual(project(swapped), observer)
  assert.deepEqual(pending(swapped), [2, 3])
  assert.equal(project(swapped, 3).turn.kind, 'rest')
  assert.equal(project(swapped, 2).turn.kind, 'inspect')
  move(s, 2, { kind: 'rest' })
  reject(s, 2, { kind: 'rest' })
  assert.deepEqual(project(s), observer)
  assert.deepEqual(pending(s), [3])
  act(s, 3, 'inspect', 1)
  assert.equal(s.phase, 'speak')
  assert.deepEqual(s.replay, [{ day: 1, seat: 3, kind: 'inspect', target: 1 }])
})

test('转托管补足最后的静默回执，但不能跳过实际技能或重做已交行动', () => {
  const s = firstNight()
  s.players[2].type = 'agent'
  const unplayed = structuredClone(s)
  takeover(unplayed, 3)
  takeover(unplayed, 2)
  assert.deepEqual(pending(unplayed), [3])
  assert.equal(project(unplayed, 3).turn.kind, 'inspect')
  act(s, 3, 'inspect', 1)
  assert.equal(project(s, 3).turn, null)
  assert.deepEqual(project(s, 3).self.checks, [])
  takeover(s, 3)
  assert.deepEqual(pending(s), [2])
  takeover(s, 2)
  assert.equal(s.phase, 'speak')
  assert.equal(project(s).players[1].type, 'bot')
  assert.deepEqual(project(s, 3).self.checks, [{ day: 1, target: 1, shadow: true }])
  assert.equal(s.replay.length, 1)
})

test('越序、空话、超长、错误类型和重复行动均不改变状态', () => {
  const s = fixture()
  reject(s, 2, { kind: 'speak', text: '抢话' })
  for (const text of [false, '  ', '星'.repeat(161)]) reject(s, 1, { kind: 'speak', text })
  move(s, 1, { kind: 'speak', text: '🌟'.repeat(160) })
  assert.deepEqual(speeches(s), [2, 3, 4, 5, 6])
  reject(s, 1, { kind: 'vote', target: 1 })
  reject(s, 1, { kind: 'vote', target: '2' })
  reject(s, 1, { kind: 'attack', target: 3 })
  act(s, 1, 'vote', 2)
  reject(s, 1, { kind: 'vote', target: 3 })
})

test('密票收齐才公布，恢复存档后仅加投一次，再平无人出局', () => {
  let s = fixture()
  assert.deepEqual(speeches(s), [1, 2, 3, 4, 5, 6])
  const before = project(s)
  const other = project(s, 1)
  act(s, 6, 'vote', 2)
  s = JSON.parse(JSON.stringify(s))
  assert.deepEqual(project(s), before)
  assert.deepEqual(project(s, 1), other)
  vote(s)
  assert.deepEqual(s.events.at(-1), { day: 1, type: 'tie', targets: [1, 2] })
  assert.deepEqual(s.events.at(-2).votes.map(v => v.target), ballot)
  assert.deepEqual(project(s, 1).turn, { kind: 'vote', options: [2], runoff: true })
  reject(s, 3, { kind: 'vote', target: 4 })
  vote(s)
  assert.equal(s.events.at(-2).runoff, true)
  assert.equal(s.events.at(-1).type, 'skip')
  assert.deepEqual(pending(s), [1, 2, 3, 4])
  assert.equal(project(s, 2).turn.kind, 'rest')
  assert.deepEqual(project(s).targets, [])
  assert.equal(s.day, 2)
})

test('守卫可自守但不能连守，潜影轮换，其他人的夜间行动互不可见', () => {
  const s = fixture()
  speeches(s)
  vote(s)
  vote(s)
  const spectator = project(s)
  const guard = project(s, 4)
  assert.deepEqual(project(s, 1).turn.options, [3, 4, 5, 6])
  reject(s, 1, { kind: 'attack', target: 2 })
  reject(s, 3, { kind: 'inspect', target: 1 })
  act(s, 1, 'attack', 4)
  act(s, 3, 'inspect', 2)
  assert.deepEqual(project(s), spectator)
  assert.deepEqual(project(s, 4), guard)
  act(s, 4, 'guard', 4)
  assert.equal(s.phase, 'night')
  assert.deepEqual(project(s), spectator)
  move(s, 2, { kind: 'rest' })
  assert.equal(project(s, 4).self.lastGuard, 4)
  assert.equal(s.events.at(-1).type, 'peace')
  assert.deepEqual(speeches(s), [2, 3, 4, 5, 6, 1])
  vote(s)
  vote(s)
  assert.deepEqual(pending(s), [2, 3, 4])
  assert.equal(project(s, 2).turn.kind, 'attack')
  reject(s, 4, { kind: 'guard', target: 4 })
})

test('无可查者自动跳过，存活发言跨过空位，潜影全出局终止', () => {
  const s = fixture()
  speeches(s)
  vote(s, 5)
  move(s, 2, { kind: 'rest' })
  assert.equal(project(s).players[4].role, 'villager')
  assert.equal(project(s).players[0].role, undefined)
  assert.equal(project(s, 5).turn, null)
  act(s, 1, 'attack', 4)
  act(s, 4, 'guard', 4)
  act(s, 3, 'inspect', 4)
  assert.deepEqual(speeches(s), [2, 3, 4, 6, 1])
  vote(s, 2)
  act(s, 3, 'inspect', 6)
  act(s, 4, 'guard', 6)
  act(s, 1, 'attack', 6)
  speeches(s)
  vote(s, 6)
  assert.deepEqual(pending(s), [1, 3, 4])
  move(s, 3, { kind: 'rest' })
  act(s, 1, 'attack', 4)
  act(s, 4, 'guard', 4)
  speeches(s)
  vote(s, 1)
  assert.equal(s.winner, 'good')
  assert.deepEqual(pending(s), [])
  assert.equal(project(s).replay.length, 9)
  reject(s, 3, { kind: 'speak', text: '结束' })
})

test('平票后改判，守卫遇袭，达到半数即停并公开夜间记录', () => {
  const s = fixture()
  speeches(s)
  for (const seat of pending(s)) act(s, seat, 'vote', seat % 2 ? 6 : 5)
  vote(s, 5)
  move(s, 2, { kind: 'rest' })
  act(s, 4, 'guard', 6)
  act(s, 1, 'attack', 4)
  act(s, 3, 'inspect', 6)
  const view = project(s)
  assert.equal(view.phase, 'over')
  assert.equal(view.winner, 'shadow')
  assert.deepEqual(view.players.map(p => p.role), roles)
  assert.deepEqual(view.events.at(-1), { day: 2, type: 'out', seat: 4, role: 'guard', reason: 'attack' })
  assert.deepEqual(view.replay.map(a => a.kind), ['inspect', 'attack', 'inspect', 'guard'])
})

test('第五日完成投票后仍未分胜负才和局', () => {
  const s = fixture()
  for (let day = 1; day <= 5; day++) {
    if (day > 1) {
      const protectedSeat = day % 2 ? 5 : 4
      if (day % 2 === 0) move(s, 2, { kind: 'rest' })
      act(s, day % 2 ? 2 : 1, 'attack', protectedSeat)
      act(s, 4, 'guard', protectedSeat)
      act(s, 3, 'inspect', project(s, 3).turn.options[0])
    }
    speeches(s)
    vote(s)
    assert.equal(s.winner, null)
    vote(s)
  }
  assert.equal(s.winner, 'draw')
  assert.equal(s.day, 5)
  assert.deepEqual(pending(s), [])
})
