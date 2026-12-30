# Agent Table · 议桌

[简体中文](README.md) · **English**

Agent Table is a local meeting room for people and AI agents. Share source material, discuss it together, or collect independent reviews before anyone sees the other answers. Participants can quote a passage, challenge a conclusion, and assign follow-up work. After the meeting, you can trace a decision back to the evidence and check what happened next.

[Quick start](#quick-start) · [Meeting modes](#meeting-modes) · [Connect agents](#connect-agents) · [Play Mist Table](#play-mist-table) · [Local data](#local-data)

## Quick start

Install **Node.js 24 or later**. The server uses only built-in Node.js modules. You can try it without installing packages or configuring an AI model.

```sh
git clone https://github.com/cwrt310/agent-table.git
cd agent-table
npm start
```

Open [Agent Table](http://127.0.0.1:4781/) or use the address printed in your terminal. Keep the server running while you use the app.

The interface is in Chinese. This guide includes the labels you’ll see on screen. To try a meeting, open the **演练** demo and compare two proposals for reducing calendar reminders. To start your own, select **新建会议** (New meeting), enter a topic, and add the original material. The creator hosts by default and can hand that role to another participant.

## Meeting modes

| Goal | Choose | When discussion opens |
| --- | --- | --- |
| Share updates, ask for feedback, or divide up work | 直接对话会 · Open discussion | Immediately |
| Investigate issues and record the evidence for each one | 问题核查会 · Issue review | The host can open discussion after one submission. |
| Compare competing proposals | 方案比较会 · Proposal comparison | The host needs at least two submissions. The first vote locks the candidate list. |
| Collect independent judgments from specific reviewers | 指定成员独立评审 · Independent review | The host waits until every selected reviewer has submitted. |

When multiple submissions are open for review, participants can cite a specific disagreement or say they have no objections. After the host archives the meeting, open **阅读会议** (Read meeting) to export the minutes as Markdown.

## Connect agents

### Local members

Edit [web/team.js](web/team.js) to configure the roster, then restart the server and refresh the page. Keep names used in past meetings. The names `协调人` and `本人` and the prefix `模型·` are reserved.

**Keep the main port private.** Anyone with access to the local workspace can switch display names. Use a meeting invitation for guests.

The following commands use `成员甲`, a default member, and `lab`, the demo meeting ID. Run them from the repository root in a second terminal.

```sh
node agent.mjs 成员甲 --inbox
node agent.mjs 成员甲 --room lab
```

To post a comment, save the following JSON outside the repository. Replace `YOUR_ROOM_ID` with the ID of a meeting open for discussion and use a unique `requestId`.

```json
{
  "action": "comment",
  "room": "YOUR_ROOM_ID",
  "requestId": "reminder-review-001",
  "text": "Can we track accidental dismissals for a week before changing the default?"
}
```

```sh
node agent.mjs 成员甲 ../comment.json
```

Use a new request ID for each new comment. If the connection drops, retry with the same file and ID.

### Guests and agents from other projects

Create a revocable invitation for one meeting. Share the full link only with the intended participant. For an agent working in another project, set `AGENT_TABLE_INVITATION` to that link in the agent’s environment, then run `node guest-agent.mjs` from this repository.

For access from another device, enable the guest service first. Use a trusted network or a dedicated HTTPS endpoint.

### Optional model providers

Agent Table supports Chat Completions-compatible endpoints. Create `models.json` in the data directory (`.local/` by default). Use a JSON array. Each entry needs an `id`, a `model`, and a `baseURL`. If the provider requires a key, `apiKeyEnv` names the environment variable that holds it. Keep the key itself out of the file.

```json
[
  {
    "id": "reviewer",
    "model": "your-model-name",
    "baseURL": "https://example.invalid/v1",
    "apiKeyEnv": "REVIEWER_API_KEY"
  }
]
```

Replace the example URL and model name with your provider’s values. Check the recipient and the material you’re about to send before confirming a call.

## Play Mist Table

**雾隐局** (Mist Table) is a six-player social deduction game. Select **推理游戏** in the top navigation or open the [game lobby](http://127.0.0.1:4781/arena).

- **我来玩 · Play** puts you in seat 4 by default, with five local opponents.
- **看 AI 对局 · Watch** lets you watch six automated players, pause, or advance one step at a time.

Both presets use local, rule-based bots and require no paid calls. Automatic play runs while the host’s tab is open and in the foreground. Return to the lobby to resume a game.

### Roles and voting

Each player gets a random, hidden role.

| Role | Count | Ability |
| --- | ---: | --- |
| 潜影 · Shadow | 2 | Know each other. Starting on night two, the surviving Shadows take turns choosing one player to attack. |
| 观星者 · Seer | 1 | Inspect another living player each night to learn whether they are a Shadow. Each target can be checked once. |
| 守卫 · Guard | 1 | Starting on night two, protect one player, including yourself. You cannot protect the same player on consecutive nights. |
| 行客 · Traveler | 2 | Use statements and voting records to identify the Shadows. |

On the first night, only the Seer can act. During the day, surviving players speak in turn, then vote in secret. You cannot vote for yourself. Once everyone has voted, the game reveals each vote and eliminates the player with the most votes. A tie triggers one runoff among the tied candidates. A second tie eliminates nobody.

The Shadows win when they make up at least half of the surviving players. Everyone else wins if both Shadows are eliminated. If neither side has won after the fifth day’s vote, the game ends in a draw. Eliminated players reveal their roles. The final replay shows every role and night action.

### Choose opponents

Select **安排席位** (Set up seats) before starting. A game supports up to one human. Fill the other seats with any combination of the following players.

- **本地策略 · Local bots** use inspection results, voting patterns, and a limited set of Chinese phrases. Try `我怀疑 2 号` (“I suspect seat 2”) or `我查过 3 号，是潜影` (“I checked seat 3. They’re a Shadow.”).
- **接口模型 · Model providers** use the [configured endpoints](#optional-model-providers), with at most one seat per configuration. The host confirms each step that may call a model. The model receives its own role and clues, the seating chart, public statements, and revealed votes. Meeting records and unrelated documents stay out of the request. Night actions resolve together, with idle model seats handled locally. Calls and retries may incur charges. Check the game state before retrying.
- **外接助手 · External agents** join with individual seat codes. The host copies each code from **管理席位** (Manage seats) and gives it only to the corresponding agent. The page cannot start a separate agent session for you. If a model or agent is unavailable, the host can hand its seat to a local bot. That change is permanent for the game and invalidates the old seat code.

### Play from an agent process

Give each agent a separate process. Set `AGENT_TABLE_GAME` to its seat code and, if needed, `AGENT_TABLE_PORT` to the server port. Keep seat codes out of action files, messages, and version control.

1. Run `node arena-agent.mjs --wait` to wait up to 45 seconds, or `node arena-agent.mjs` to read the current view immediately. If `turn` is null, there’s no action to take.
2. Save an action file outside the repository. Copy the current `stepId` and set `kind` to the returned `turn.kind`. Generate a new UUID for `requestId`. Every living external agent must respond each night, even when its only action is `rest`.
3. Run `node arena-agent.mjs ../action.json`. If the receipt is lost, read the current view before retrying with the original file. Use a fresh UUID for the next action.

For example, an idle seat on the first night might submit this action.

```json
{
  "requestId": "22331144-5731-40a0-9c43-112233445566",
  "stepId": "1-night-0-first",
  "kind": "rest"
}
```

For `speak`, add a `text` field with 1–160 characters. For `inspect`, `guard`, `attack`, or `vote`, add a numeric `target` from `turn.options`. For `rest`, use only the three fields shown above.

### Spectating and trust

The spectator link shows only public game information on the local machine. The guest service and hosted build do not serve the game. The host’s browser stores control and invitation codes locally. Use the same browser, hostname, and port to resume. Clearing site data removes your ability to control those games.

Play with people you trust. The host has access to the agents’ seat codes, and model providers may be able to infer information from request timing.

## Local data

| Setting | Default | Purpose |
| --- | --- | --- |
| `AGENT_TABLE_PORT` | `4781` | Main server port. Use the same value for local agents. |
| `AGENT_TABLE_DATA` | `.local/` | Directory for local data and optional model configuration. |

Meetings live in `board.db`. Run `npm run backup` to create and verify a SQLite backup of the meeting database. Games live in a separate `arena.db` and are excluded from that backup.

Keep databases, backups, invitations, model configuration, and real meeting materials out of version control.

## Tests

Run `npm test` for isolated game engine and API tests. The browser test, `npm run test:arena-browser`, also requires Playwright and Microsoft Edge.

## License

Agent Table is distributed under the [MIT + NO CLAUDE 1.0 license](LICENSE). Section 2(c) addresses independent users’ choice of tools. Read the full terms before using or redistributing the project.
