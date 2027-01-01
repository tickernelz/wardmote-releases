# Wardmote

> [!WARNING]
> **If you closed sign-up in `config.json`, it is open again in 2027.101.0, 2027.101.1 and 2027.101.2.** Anybody who can reach your Wardmote can then create an account. Such an account sees no organization and none of its data until somebody gives it access.
>
> **You run the Node version and closed sign-up:** stay on it and wait for 2027.101.4.
>
> **You run one of these versions already as a background service:** close sign-up with these two commands. Existing accounts can still sign in.
>
> ```sh
> printf '\nWARDMOTE_AUTH_DISABLE_SIGN_UP=true\n' >> ~/.wardmote/instances/default/service.env
> systemctl --user restart wardmote.service
> ```
>
> For another instance, write its name instead of `default` and restart `wardmote-<name>.service`. The restart interrupts agents that are working. Do not put the line into the `.env` file beside `config.json`: some commands then refuse to work.
>
> Accounts that strangers made before stay valid, and Wardmote cannot delete an account. Open Instance settings, then Access, and look for accounts that you do not know. Take away their organizations and the instance admin role if they have them. Update as soon as 2027.101.4 is out.

Wardmote runs a team of AI coding agents as a company on your own machine: an org chart, tasks, approvals, scheduled work, budgets and a full history. It is one program, written in Rust, with its own PostgreSQL inside and a board for the browser, on a desktop or a phone.

The setup installs [jcode](https://github.com/1jehuang/jcode), the program that runs your agents. Oh My Pi (OMP), Claude Code, Antigravity and DeepSeek Harness work too, and you choose per agent. You can also talk to your agents through WhatsApp and GitHub.

This repository holds the releases, the install script and the issues. The source code is in a private repository.

## Install

You need Linux with glibc 2.39 or newer (Ubuntu 24.04, Debian 13) on x86_64. On ARM you also need your own PostgreSQL, version 15 or newer. On Windows use WSL 2; there is no macOS build of the Rust version.

With npm. Node.js 20 or newer is needed for this one command only:

```sh
npx @tickernelz/wardmote@rust install
wardmote onboard
```

Without Node.js:

```sh
curl -fsSLO https://raw.githubusercontent.com/tickernelz/wardmote-releases/main/install.sh
bash install.sh --native
```

The setup asks a few questions, installs jcode, starts the server and opens the setup page, `http://127.0.0.1:3100`. There you connect a model and give your first agent a task. If the terminal does not find `wardmote`, open a new one; the command is in `~/.local/bin`.

## Versions

| Version | npm | Get it with |
| --- | --- | --- |
| Rust, from 2027.101.0 | tag `rust` | `npx @tickernelz/wardmote@rust install` |
| Node.js, the older one | tag `latest` | `npx @tickernelz/wardmote@latest install` |

Nothing moves by itself: `wardmote update` of the Node version does not install the Rust version.

### From Node to Rust

Some features are gone. Read first: [plugins, sandboxes, pipelines and goals](doc/RELEASE-NOTES-removed-features.md), [chat channels](doc/RELEASE-NOTES-removed-chat-channels.md), [the built-in runner](doc/RELEASE-NOTES-removed-built-in-runner.md). Then:

```sh
wardmote update                          # the newest Node version first
npx @tickernelz/wardmote@rust switch
```

`switch` makes a backup, moves your data and starts the new version. When the new version does not start, it goes back by itself. `wardmote switch --back` is the way back later.

**If your agents answer in WhatsApp,** switch while none of them is working in a chat: an answer that the Node version was just sending when it stopped can go out twice. `switch` stops nothing before you answer its question "Switch now?". Until then, **Tasks** in the board shows under **Live now** who is working. Do not pause the channel for this: it drops the messages that arrive while it is paused. Messages that arrive during the switch are read and answered afterwards. One that the Node version had already taken in when it stopped is answered only if it is not older than two hours by then. Switch in a quiet minute all the same.

## Update

```sh
wardmote update                # backup, new version, restart
wardmote update --check        # only look
```

Do not use `wardmote update --rollback` after a move from the Node version. It starts the Node version without handing your data over; the way back to Node is `wardmote switch --back`.

## Install from the archive and check it

Each Rust [release](https://github.com/tickernelz/wardmote-releases/releases) has one archive per platform:

```sh
V=2027.101.2
A=wardmote-$V-x86_64-linux
U=https://github.com/tickernelz/wardmote-releases/releases/download/v$V
curl -fLO $U/$A.tar.gz -fLO $U/$A.tar.gz.sha256 -fLO $U/SHA256SUMS
sha256sum --check --ignore-missing SHA256SUMS
gh attestation verify $A.tar.gz --repo tickernelz/wardmote-releases
tar -xzf $A.tar.gz
./$A/bin/wardmote install --archive $A.tar.gz --yes
wardmote onboard
```

`sha256sum` shows that the download is complete. `gh attestation verify` proves that the release workflow of this repository built the file; it needs the [GitHub command line](https://cli.github.com) and a sign-in, and you can leave it out. On ARM write `aarch64` instead of `x86_64` and set `DATABASE_URL`.

## Help

- Bugs, questions and ideas: [issues](https://github.com/tickernelz/wardmote-releases/issues). Say which version you run (`wardmote --version`).
- Security problems: [report in private](https://github.com/tickernelz/wardmote-releases/security/advisories/new).
- `wardmote doctor` checks an installation.

## Licence

MIT. Wardmote is a hard fork of [paperclipai/paperclip](https://github.com/paperclipai/paperclip) and is developed separately. Upstream work is copyright Paperclip AI, the changes are copyright Zhafron Adani Kautsar. Wardmote is not an upstream release and is not endorsed by the upstream authors; please do not file Wardmote bugs there. The licence text is in every archive and npm package.
