# Release notes: seven chat channels are removed

GitHub and WhatsApp (OpenWA) stay. This release removes Slack, Discord, Microsoft Teams, Telegram, AgentMail, iMessage (Photon) and Speko voice.

## Breaking changes

- **Conversations stop.** Agents no longer receive or send messages in the seven channels. Messages that wait for delivery are not sent.
- **New connections are refused.** The API answers 400 with "This chat provider is not supported". Existing endpoints answer 404.
- **Routes, tools and skills are gone:** Slack registration, email, voice, the Photon check, the action resolution, their agent tools, the `email` CLI command, and the bundled skills `slack` and `agentmail`. An agent that still selects one of these skills runs without it. A copy that you made stays.

The Slack tool connection (MCP) is not a chat channel and stays.

## Before you update

Do this in the version you run now, if you use one of these channels. The new version cannot call these providers any more.

1. Finish or stop the runs that answer in these channels.
2. Open Connectors and remove each connection of these services. For Telegram and AgentMail this also removes the webhook at the provider. For AgentMail it also removes the inbox key.
3. Revoke the bot token, the app or the API key at the provider.

If you did not use these channels, you do not have to do anything.

## After you update

- Tasks, comments, files and run history stay. You can give such a task to another agent, start it again and complete it in the board.
- Connectors lists each remaining connection as "No longer supported". Remove it to delete its saved credentials. A credential that something else uses stays in Secrets.
- Webhooks that still exist at a provider get an error. Delete them there.
- The removal deletes no data. The stored rows stay.
