# Release notes: plugins, cloud sandboxes, pipelines, goals and smaller features are removed

This release removes features that had no users. Connectors, MCP servers, skills, cases, projects, routines, and the local and SSH environments stay.

## Breaking changes

- **Plugins are gone:** the plugin system, its SDK, and all plugin packages. Connections that a plugin made are not called any more.
- **Cloud sandboxes are gone.** An agent runs on the server or in an SSH environment. A run on a cloud environment stops before it starts. Wardmote never uses the server as a replacement.
- **Low-trust runs and guests of a GitHub review bot do not run.** They needed a cloud sandbox. The readiness check of the bot says so. Low-trust can no longer be chosen for an agent. An agent that has it shows a note; set its trust preset to Standard to let it run again.
- **Adapter packages of your own cannot be installed or run yet.** A stored one stays in the list and can be removed.
- **Pipelines are gone.** Cases stay.
- **Company goals are gone.** Projects and tasks stay.
- **Smaller features are gone:** pixel office, fast responses, the Browser Use cloud connector, feedback votes and exports, skill tests, skill stars, skill comments, AI subscriptions and billing invoices.
- **API routes and MCP tools of these features are gone.** The routes answer 404. Fields of these features are not in the responses any more.
- **CLI commands are gone:** `wardmote plugin`, `wardmote goal`, `wardmote feedback` and `wardmote pipelines`.
- **`WARDMOTE_SETTING_DEFAULTS` has no effect.** `WARDMOTE_EXECUTION_MODE` has no effect on a new database.

## Before you update

Do this in the version you run now, if you use one of these features. The new version cannot call the providers any more.

1. Finish or stop the runs in cloud sandboxes. Copy files that exist only there. Then delete sandboxes and cloud browsers that you do not need.
2. Give each agent on a cloud environment a local or an SSH environment, and test it.
3. Export the data that you want to keep outside the database.
4. Revoke the API keys of the sandbox and browser providers.

If you did not use these features, you do not have to do anything.

## After you update

- Tasks, comments, files, run history and costs stay.
- An environment of a removed type is listed as "no longer supported". You can delete it. An agent that still selects it can only be changed together with its environment.
- An SSH environment cannot be deleted, or moved to another host, port or user, while an agent works on its host or while the host has not confirmed that the agent stopped. If the host never answers again, an instance administrator chooses "Host is gone" after at least one failed attempt. Files that were only on that host are then lost.
- A task that last ran in a cloud sandbox can continue in another environment. Files that were only in the sandbox are not copied back. If Wardmote knows of such files from an old run, a comment on the task names the sandbox.
- If the instance allowed agents only in cloud sandboxes, no agent starts on the server. An instance administrator removes this limit in Settings > General.
- A routine that a plugin managed is paused and shows the reason. It starts again only when a person switches it on.
- A connection of a removed type is listed as unsupported. Remove it to delete its saved credentials. A credential that something else uses stays in Secrets.
- An old company package can still be imported. The import skips the removed parts.
- The removal deletes no data. The stored rows stay until you delete the company, the agent or the project.
