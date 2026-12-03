# Claude Notifier

A Claude Code mod that gives Claude a **Notify** tool: a macOS notification that shows right away, also while you are looking at the chat. Claude Code's own PushNotification skips the notification while you are active in the session; this one never does.

Claude decides per notification whether it is **persistent**, staying on screen until you close it, or **short-lived**, leaving after 30 seconds. It can also send one without a sound. A click on a notification brings back the app the session runs in: the Claude desktop app, or your terminal.

The notification shows the session's project folder under its title, so you can tell sessions apart.

## How it works

The mod registers the tool `mcp__notifier__notify` and hands each notification to a small helper app, **Claude Notifier**, which shows it through macOS's notification center. Coming from an app of its own, a notification is shown while Claude or your terminal is the app in front.

The helper asks macOS for the **Alerts** style, so its notifications stay on screen until closed. A short-lived one is taken away by a copy of the helper that waits out the time, detached from Claude Code, so a reload or an ended session can't keep it on screen.

The helper takes Claude's icon from the installed Claude desktop app, when there is one.

## Setup

1. The first notification asks macOS whether **Claude Notifier** may send notifications: allow it. You can change that later in **System Settings > Notifications > Claude Notifier**.
2. Keep its style at **Alerts** there. With **Banners**, persistent notifications leave the screen after a few seconds; the tool then tells Claude so.

macOS's Focus modes hold the notifications back like any other app's.

## Install

From a shell, in this folder:

```bash
claude plugin marketplace add ./
claude plugin install notifier@notifier --scope user
```

The tool builds the helper on its first use when it is missing, which needs Xcode's command line tools. To build it yourself:

```bash
helper/build.sh
```

The app lands in `~/Applications/Claude Notifier.app`. Keep it there, on the startup disk: macOS looks for it at login, before other disks are mounted, and takes its notification permission away when it can't find it.

## Development

```bash
claude plugin validate .
claude plugin test .
cd helper && swift test
```

`hooks/register.ts` registers the tool and runs the helper; `hooks/notify.ts` reads the tool's arguments, builds the helper's arguments and turns its answer into what Claude reads. The helper is a Swift package: `NotifierCore` reads its arguments and writes its answer, and `claude-notifier` is the app around it.
