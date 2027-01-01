# Wardmote

Wardmote runs a team of AI coding agents as a company on your own machine: an org chart, tasks, approvals, scheduled work, budgets and a full history. It is one program, written in Rust, with its own PostgreSQL inside and a board for the browser, on a desktop or a phone.

The setup installs [jcode](https://github.com/1jehuang/jcode), the program that runs your agents. Oh My Pi (OMP), Claude Code, Antigravity and DeepSeek Harness work too, and you choose per agent. You can also talk to your agents through WhatsApp and GitHub.

This repository holds the releases, the install script and the issues. The source code is in a private repository.

## Install

You need Linux with glibc 2.39 or newer (Ubuntu 24.04, Debian 13) on x86_64. On ARM you also need your own PostgreSQL, version 15 or newer. On Windows use WSL 2; there is no macOS build of the Rust version.

With npm. Node.js 20 or newer is needed for this one command only:

```sh
npx @tickernelz/wardmote install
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
| Rust, the main version | `latest` | `npx @tickernelz/wardmote install` |
| Node.js, gets no new releases | `2026.1231.3` | `npx @tickernelz/wardmote@2026.1231.3 install --version 2026.1231.3` |

Commands with `@rust` from older instructions go on working: that tag stays and always names the same version.

### From Node to Rust

Some features are gone. Read first: [plugins, sandboxes, pipelines and goals](doc/RELEASE-NOTES-removed-features.md), [chat channels](doc/RELEASE-NOTES-removed-chat-channels.md), [the built-in runner](doc/RELEASE-NOTES-removed-built-in-runner.md). Then:

```sh
wardmote update            # or the update button
```

From 2026.1114.0 on, this moves the Node version with all your data. If you once chose a version with `--version`, use the button. Version 2026.1113.0 first needs `wardmote update --version 2026.1231.3`, and then the button. Versions 2026.1108.1 to 2026.1112.1 cannot update themselves: make a backup, stop Wardmote, run `npx --yes --package @tickernelz/wardmote@2026.1231.3 -- wardmote install --version 2026.1231.3 --yes`, start Wardmote, and then use the button. It makes a backup, and when the new version does not start, the Node version runs again. If you still use something that is gone, it does not move you and names what it found. `wardmote switch --back` is the way back later, and `npx @tickernelz/wardmote switch` starts the move by hand.

**If your agents answer in WhatsApp,** move while none of them is working in a chat: an answer that the Node version was just sending when it stopped can go out twice. **Tasks** in the board shows under **Live now** who is working. Do not pause the channel for this: it drops the messages that arrive while it is paused. Messages that arrive during the move are read and answered afterwards. One that the Node version had already taken in when it stopped is answered only if it is not older than two hours by then. Choose a quiet minute all the same.

## Update

```sh
wardmote update                # backup, new version, restart
wardmote update --check        # only look
```

The way back to the Node version is `wardmote switch --back`. Do not use `wardmote update --rollback` for it: 2027.101.0 then starts the Node version without handing your data over, and later versions refuse.

## Install from the archive and check it

Each Rust [release](https://github.com/tickernelz/wardmote-releases/releases) has one archive per platform:

```sh
V=2027.102.1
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
