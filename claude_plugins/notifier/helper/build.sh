#!/bin/bash
# Builds the helper app the notifier mod shows notifications through and installs it: ~/Applications/Claude Notifier.app.
#
# The app has to be on the startup disk. At login macOS looks for every app that may send notifications, and deletes the
# permission of one it can't find. Other disks are mounted only after that, so an app on one of them loses its permission
# with every restart.
#
# The app takes Claude's icon from the installed Claude desktop app, when there is one, so its notifications look like
# Claude's. Its Info.plist asks macOS for the Alerts style, which keeps a notification on screen until it is closed: the
# helper takes a short-lived one away itself, so one style serves both kinds.
set -euo pipefail

HELPER_DIR="$(cd "$(dirname "$0")" && pwd)"
APP="$HOME/Applications/Claude Notifier.app"
CLAUDE_ICON="/Applications/Claude.app/Contents/Resources/electron.icns"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

cd "$HELPER_DIR"
swift build -c release --product claude-notifier
BINARY="$(swift build -c release --show-bin-path)/claude-notifier"

# Files are overwritten in place, so a rebuild needs nothing removed.
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp -f "$BINARY" "$APP/Contents/MacOS/claude-notifier"
cp -f "$HELPER_DIR/Info.plist" "$APP/Contents/Info.plist"
if [ -f "$CLAUDE_ICON" ]; then
    cp -f "$CLAUDE_ICON" "$APP/Contents/Resources/AppIcon.icns"
fi

# An ad-hoc signature is enough for macOS to let the app ask for and send notifications on this computer.
codesign --force --sign - "$APP"
# Registered, macOS can start the app for a click on one of its notifications after the app has quit.
"$LSREGISTER" -f "$APP"

echo "Built $APP"
