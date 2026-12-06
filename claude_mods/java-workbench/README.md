# Java Workbench

A mod that adds an IDE-like sidebar for Java projects to the Claude app's Code tab, made for Minecraft mods (Fabric, NeoForge, Forge and Quilt, single-loader or multiloader) and for agent root setups, where one session works on several workspaces of a mod, one per Minecraft version.

The **Workbench** button sits at the right end of the row above the prompt, in every session. Outside Java projects the sidebar says it is for Java projects only.

## Features

- **Overview**: every workspace in one compact row: Minecraft version, loaders, branch and uncommitted changes. Click a row for its Java and Gradle versions, modules and path, with Open in IntelliJ, Show in Finder and Show Jars. Version properties that differ between workspaces (like `mod_version`) get a warning. **Build All** builds every workspace one after another and marks each one built or failed. The memory section shows the running Gradle daemons and lets you stop them.
- **Run**: pick a workspace and a run target and press Run. Targets are each loader's Gradle runs (client, server, data), the Gradle run configs saved in IntelliJ, shell scripts at the project's top, and a main class picker for plain Java projects. The right JDK is picked from the project's Java version.
  - Live console with Fabric, Forge, NeoForge and vanilla log lines parsed: colored levels, short logger names, your own mod's lines highlighted, Minecraft `§` colors, stack traces folded with your own frames marked.
  - Filter by level or text, copy, clear, open the game's log file, and **Ask Claude** to put an error into the prompt.
  - Build progress, the game's startup stages and startup time, and the game's memory use.
  - **Stop** ends a run cleanly (Gradle cancels the build and the game with it), **Kill** ends it at once. Console input for servers and plain programs.
  - Several runs at once, each with its own console.
- **Changes**: the changed files of every workspace and of the agent root. Pick the repositories to commit, let Haiku write the messages (one call for all of them; ports of the same change get the same message) or write your own, add an optional `Fixes #12` / `Implements #12` footer, then **Commit & Push**. Repositories that are behind their remote offer Pull, ones with unpushed commits offer Push.
- **History**: the commits of any workspace and branch, with search. Click a hash to copy it; open a commit for its full message, its files and a GitHub link. In an agent root, each commit says in how many workspaces a commit with the same message exists, so changes that weren't ported to every version stand out.

## How it finds the project

- A folder with Gradle or Maven files, or `src/main/java`, is a Java project.
- A folder named `<name>_agent_root` is an agent root. Its workspaces are the folders added to the session (as the desktop app records them) and the `<name>-<version>` folders next to it. Added folders of another project, such as another mod's sources added for reference, are listed apart and never committed or built.

## Requirements

- A Claude Code version with mod support (function hooks, early access).
- `git`, and the [GitHub CLI](https://cli.github.com) logged in with `gh auth login` for pushing and pulling. Pushes use only the gh login, like the Commit & Push mod.
- The JDKs your projects need, found through `/usr/libexec/java_home` (macOS).

## Install

Copy this folder to `~/.claude/mods/java-workbench`, then register and install it from a terminal:

```bash
claude plugin marketplace add ~/.claude/mods/java-workbench
```

```bash
claude plugin install java-workbench@claudeapp-javaworkbench --scope user
```

It loads in every Code session started afterwards, in the desktop app's Code tab and in the terminal.

## Good to know

- A run belongs to its session: closing the session, or reloading the mod, ends it.
- Stop Daemons stops every Gradle daemon on the machine, those other sessions or IntelliJ use included. It is held back while a run or build of this sidebar is live.
- The diffs of the picked repositories are sent to Haiku to write the messages, as with any other Claude request.
- Repository git hooks (pre-commit, commit-msg, pre-push) don't run: the mod API runs git with them turned off.

## Development

```bash
claude plugin validate .
claude plugin test .
```

`TESTING_GUIDELINES.md` describes the tests and the live harness that runs the mod's logic against real projects, git and processes.
