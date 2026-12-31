# EcoPrompt for Claude Code

A plugin that helps you spend fewer tokens in Claude Code. Early version: **no savings proven yet**, see the test result below.

- **Shorter answers, fewer steps.** Adds a few short rules at the start of each chat (about 115 tokens).
- **Size note.** Tells you when a chat passes 100k, 200k, 400k and 700k tokens, and about what each step now costs to re-read. Only you see it, so it uses no tokens.
- **`/ecoprompt:receipt`** shows where this chat's tokens went. **`/ecoprompt:receipt week`** adds up the last 7 days on this computer. It prints without asking Claude, so it uses no tokens.

Dollar figures are estimates at API list prices (`prices.json`, checked 2026-12-31). On a monthly plan they are not your bill.

**Privacy.** Nothing is sent anywhere. The receipt opens the chat files Claude Code already keeps on your computer and uses only the token counts, model names and times. The plugin saves one number per chat: the last size mark it told you about.

## Install

Needs Node.js 18 or newer. In a terminal, with the path to this folder:

```sh
claude plugin marketplace add /path/to/claude-plugin
claude plugin install ecoprompt@learntav
```

Remove it with `claude plugin uninstall ecoprompt@learntav`.

## Why it does not squeeze files or command output

That is the obvious idea, but tests found it does not reliably save money. JetBrains measured one such tool at 7.6% *more* per task at low effort and no change at high effort ([post](https://blog.jetbrains.com/ai/2026/07/rtk-claude-code-token-savings/)). A study of 2,908 runs found about 80% of the bill was the chat being stored and re-read, and command output about 3% ([paper](https://www.alphaxiv.org/abs/2607.12161)). Squeezing can also make Claude take extra steps, and every step re-reads the chat.

EcoPrompt's word-trimmer is not included either: a plugin's hooks can add to or block what you type, but not rewrite it.

## Test result

Quick test, 2026-12-30: 8 made-up jobs, once with and once without the plugin, Sonnet 5.6. Cost was 2.8% lower with it, but the likely range per job was 4.8% cheaper to 0.6% dearer, so it could be luck. Claude wrote 15.3% fewer tokens. All jobs were correct both ways. The jobs were short, so this says nothing about long chats, where the size note is meant to help.

## Test

```sh
node --test claude-plugin/test/plugin.test.mjs
node claude-plugin/bench/run.mjs --once   # uses your Claude plan
```
