<div align="center">

# 🧚‍♀️ mylia

### ✦ My Little AI ✦

> *A lightweight AI agent harness for Discord.*

**mylia** (pronounced 'maria' or '마리아') gives you a self-hosted AI agent that runs in Discord. It comes with persistent memory, file editing, scheduled tasks, an extensible skill system and optional shell access — all in a minimal, low-dependency package.

</div>

---

## What's New

This is a work in progress! Gemini, OpenRouter, Ollama and Claude Code are supported. Feedback and suggestions are welcome.

> [!IMPORTANT]
> **Breaking: the agent no longer has full system access (Gemini, OpenRouter, Ollama).** `read_file`, `edit_file`, `view_image` and `send_attachment` now only work inside the workspace. To reach the rest of your machine, turn on `execute_shell` — it isn't sandboxed and runs commands as your user. It's off for new installs.
>
> **Claude Code mode keeps full disk access.** Claude Code's own tools can read, write and run anything your user account can. mylia's limits don't apply, so you're trusting Claude Code with your system.

- **Separate workspace.** The agent's files now live in their own folder (default `~/mylia/`), apart from mylia's config and logs in `~/.mylia/`. See [Folders](#folders).
- **Claude Code as the AI engine.** Run mylia on your own logged-in [Claude Code](https://code.claude.com/docs). See [Claude Code provider](#claude-code-provider).

---

## Getting Started

### 1. Create a Discord bot

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and create a new application.
2. Under **Bot**, click **Reset Token** and save the token.
3. Under **Bot**, turn **off** "Public Bot" and turn **on** "Message Content Intent".
4. Under **OAuth2 > URL Generator**, select the `bot` scope and invite the bot to your server.

### 2. Choose an AI provider

| `AI_PROVIDER` | Key | Example `AI_MODEL` |
|---------------|-----|--------------------|
| `gemini` | [aistudio.google.com](https://aistudio.google.com/app/apikey) — generous free tier | `gemma-4-31b-it` |
| `openrouter` | [openrouter.ai/keys](https://openrouter.ai/keys) — some models free | `google/gemma-4-31b-it:free` |
| `ollama` | None, runs locally ([ollama.com](https://ollama.com)) — needs a capable machine | `gemma4:31b` |
| `claudecode` | None, uses your Claude plan — see [Claude Code provider](#claude-code-provider) | `sonnet` |

**Recommended: Gemma 4 31B.** It's basically free and handles chat, lookups and light coding well. Any other model the provider supports works too.

### 3. Install and configure

```bash
npm install -g @jidagraphy/mylia
mylia config
```

On first run mylia asks where to put the workspace, then opens `~/.mylia/config.json`. Set:

- `DISCORD_BOT_TOKEN` and your provider's API key.
- `OWNER_IDS`: your Discord user ID, as a string (`["123456789012345678"]`). mylia ignores everyone else, and everyone if the list is empty. To get it: **Settings > Advanced > Developer Mode**, then right-click your name > **Copy User ID**.

### 4. Run

```bash
mylia start                # Start as background daemon
mylia stop | restart       # Stop or restart
mylia status               # Status, provider and model
mylia logs                 # Tail live output
mylia config               # Edit settings
mylia install-skill <url>  # Install a skill from GitHub
```

Mention the bot in Discord to chat. `/new` starts a fresh session.

---

## Folders

**Workspace** (default `~/mylia/`, set by `WORKSPACE` in config) — the agent's files. You and the agent both edit them. It's also the working directory for `execute_shell` and Claude Code.

| | |
|---|---|
| `agent.md` | System prompt: the agent's rules (`agent-claudecode.md` in Claude Code mode) |
| `soul.md` | Personality and tone |
| `user.md` | About you |
| `memory.md` | Long-term memory |
| `Memory/` | Session diaries, written automatically |
| `Skills/` | Installed skills |

**`~/.mylia/`** — mylia's own files. The agent's file tools can't touch them.

| | |
|---|---|
| `config.json` | API keys, provider, model, workspace location, settings |
| `Sessions/` | Chat logs |
| `crons.json` | Scheduled tasks |
| `.log` | Daemon output (`mylia logs`) |

**Upgrading from before 2026.12.10:** with no `WORKSPACE` in config, everything stays in `~/.mylia/` as before. To split, stop mylia, move the workspace files above into a new folder, and set `"WORKSPACE"` to it. `agent.md`, `agent-claudecode.md` and `Skills/skill-creator/SKILL.md` are only copied when missing: delete them (if you haven't edited them) to get the latest versions.

---

## Tools

| Tool | Description |
|------|-------------|
| `read_file` / `edit_file` | Read a file, or append / replace exact text (backs up to `.bak`) |
| `view_image` | Load an image for vision-capable models |
| `send_attachment` | Attach a file to the next Discord reply |
| `web_fetch` | Fetch a web page as clean text |
| `search_memory` | Search past diaries and chat logs in the current channel |
| `compact_history` | Summarize the session into a diary |
| `view_skill` | Read a skill's instructions |
| `create_cron` / `list_crons` / `delete_cron` | Manage scheduled tasks |
| `execute_shell` | Run shell commands, unsandboxed. **Off by default** |

The file tools only work inside the workspace: paths outside it, symlinks out of it, and mylia's own files are refused. Disable any tool with `disabled_tools` in config; `execute_shell` starts out there, remove it to turn the shell on. Once on, the shell can reach anything your user can.

---

## Skills

A skill is a folder in `Skills/` with a `SKILL.md` (YAML frontmatter + instructions). Skills are found automatically and listed in the agent's prompt. Ask the agent to write one (it ships with `skill-creator`), or install one:

```bash
mylia install-skill <github-repo-url>
```

> **Warning:** skills can tell the agent to run commands and change files. Review a skill before installing it.

---

## Scheduled Tasks

Crons live in `~/.mylia/crons.json`. Create them with `create_cron` or edit the file; it's re-read every minute, so no restart is needed.

```json
{
  "id": "cron_1793801995901",
  "type": "cron",
  "schedule": "0 23 * * *",
  "timezone": "Asia/Seoul",
  "channelId": "123456789012345678",
  "prompt": "Send me today's spending report.",
  "includeHistory": true,
  "historyCharBudget": 10000,
  "enabled": true
}
```

| Field | Description |
|-------|-------------|
| `schedule` | Cron expression, or an ISO timestamp for a one-shot (`type: "at"`) |
| `timezone` | IANA timezone; defaults to the system's |
| `channelId` | Discord channel the result is posted to |
| `prompt` | What the agent receives when the cron fires |
| `includeHistory` | `false` (default): no chat history. `true`: include the channel's session |
| `model` | Optional. Model for this cron only (same provider) — use a cheaper one to save usage |
| `historyCharBudget` | Optional, with `includeHistory: true`. History size for this cron, overriding `agent.historyCharBudget` |

---

## Claude Code provider

With `"AI_PROVIDER": "claudecode"`, mylia sends each message through the `claude` CLI in headless mode (`claude -p`), signed in with your own Claude account. mylia still handles Discord, crons, sessions, diaries and persona files; Claude Code does the thinking **and runs its own tools**.

It's meant for one person on their own subscription, in line with Anthropic's [terms](https://code.claude.com/docs/en/legal-and-compliance) and [usage policy](https://www.anthropic.com/legal/aup). Don't let other people use a bot that runs on your Claude login.

**Requirements**

- A paid Claude plan. mylia's usage counts against the same limits as your own Claude use.
- Claude Code installed and logged in (`claude`) on the same machine and user that runs mylia. `mylia start` checks this; `claude auth status` shows the login state. If the login expires, log in again and restart mylia.
- A recent Claude Code version (tested on 2.1.283 macOS and 2.1.322 Raspberry Pi).

**Configuration**

```json
"AI_PROVIDER": "claudecode",
"AI_MODEL": "sonnet",
"CLAUDE_CODE_BIN": "claude",
"CLAUDE_CODE_TIMEOUT_SECONDS": 600
```

The last two are optional. Set `CLAUDE_CODE_BIN` to a full path if `claude` isn't on `PATH` where mylia starts (e.g. an `@reboot` crontab line).

**How it differs from the API providers**

| | Gemini / OpenRouter / Ollama | Claude Code |
|---|---|---|
| Tools | mylia's [tools](#tools) | Claude Code's own (Bash, Read, Edit, WebFetch…) |
| What it can reach | The workspace (the whole machine only with `execute_shell` on) | **The whole machine, as your user** |
| History | mylia replays the session log | Claude Code keeps the conversation (`--resume`) |
| Instructions | `agent.md` | `agent-claudecode.md` |
| Sending files to Discord | `send_attachment` | Not supported |

- **Full disk access:** Claude Code can read, write and run anything your user can, including `~/.mylia/config.json` and anything `sudo` allows without a password. Runs use Claude Code's `auto` permission mode, where a classifier blocks risky actions; beyond that, you're trusting Claude with your system. If that's too much, run mylia as a user with less access.
- **Sessions:** each mylia session is one Claude Code session; `/new` or the idle timeout starts a fresh one. A cron with `includeHistory: true` continues its channel's session.
- **Isolation:** your own Claude Code settings (global `CLAUDE.md`, hooks, plugins) and Claude's auto-memory are off for these runs; `memory.md` stays the only memory.
- **MCP servers:** servers added with `claude mcp add` aren't loaded either. To give the agent MCP servers (e.g. a browser via [Playwright MCP](https://github.com/microsoft/playwright-mcp)), add them under `CLAUDE_CODE_MCP_SERVERS` in config, in the same shape as the `mcpServers` object in MCP setup instructions:
  ```json
  "CLAUDE_CODE_MCP_SERVERS": {
    "playwright": { "command": "npx", "args": ["@playwright/mcp@latest", "--headless", "--isolated"] }
  }
  ```
- **Failed runs** are never retried, since they may already have run commands.

---

## Disclaimer

This project is in active development and primarily made for personal use. Exercise caution if adapting for production.

---

## License

[MIT License](LICENSE)
