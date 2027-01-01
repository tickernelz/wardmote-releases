# Release notes: the built-in runner is removed

Agents run through a local adapter: OMP (`omp_local`), Jcode (`jcode_cli`), Claude Code (`claude_code`), DeepSeek Harness (`deepseek_harness`) or Antigravity (`antigravity_cli`). This release removes the adapter `wardmote_runner` with its providers: Codex, Claude, Grok, OpenCode, Cursor, Pi, Copilot, OpenAI Dot and the managed agent profiles.

## Breaking changes

- **Agents on the runner do not start.** They stay in the list as "Wardmote Runner (removed)". A wake is refused with `adapter_retired`.
- **Sign-in sessions are gone.** An AI connection now accepts an API key only. Stored subscription accounts stay in the list, and their usage stays visible, but no agent runs with them. A local adapter uses the sign-in of its own command-line tool on the server.
- **An AI connection saved in an agent's settings is ignored.** It is dropped when you change the agent's adapter. The agent then uses the sign-in of its new adapter on the server.
- **A personal AI key has no use.** Only decisions use AI connections, and they need a shared key. You can still store and revoke a personal key.
- **Runner features are gone:** session goals (`/goal`), the provider trace inspector, runtime permission requests, Dot pairing and the workspace export of a runner session.
- **CLI commands are gone:** `wardmote runtime` and `wardmote managed-agent`.
- **API routes are gone** for sign-in sessions, managed and remote agent profiles, provider traces, runtime requests, runner goals and Dot pairing.

## Before you update

Do this in the version you run now, if an agent uses the adapter `wardmote_runner`.

1. Finish or stop its runs. The new version ends a process of the old runner only when the recorded process is certain, on the same server or on the SSH host the run used. If it is not certain on the same server, the run stays open and names the process.
2. Change the agent to a local adapter and test it.

If no agent uses this adapter, you do not have to do anything.

## After you update

- Tasks, comments, files, run history and costs stay. The log of an old run still shows its messages, tools and errors.
- A run that was still active ends as `process_lost` and is not repeated. Its task becomes blocked until a person continues it.
- A message that waited behind a failed run is delivered when the agent uses a local adapter. After a run that you stopped, send a new message.
- An old run that never reported its final usage is closed with the usage that is known. Its cost shows as unpriced and does not pause a budget.
- If an old run left files in a cloud sandbox that were never copied back, Wardmote keeps that sandbox and writes a comment on the task. The comment names the provider, the sandbox and the folder. Wardmote can no longer stop or delete it, because cloud sandboxes were removed too, so it may keep running and cost money. Copy the files and delete the sandbox at the provider. You can delete the environment of such a sandbox in Wardmote at any time; that does not touch the sandbox.
- A parent task that waited for subtasks of the old runner may not continue by itself. If it stays in progress without a run, send a message to its agent.
- A person can still approve or reject a completion review that an old run left open. Approval completes the task, unless a person set a review stage on it: then the next reviewer still has to agree.
- Raw provider traces of old runs are deleted 24 hours after they were recorded.
- The removal deletes no data except these traces. The stored rows stay.
