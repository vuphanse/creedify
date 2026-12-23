#!/bin/sh
# Only shell builtins may run before the Node check: PATH can be all but empty here.
if ! command -v node >/dev/null 2>&1; then
	printf '%s\n' \
		"creedify needs Node 22 or newer, and no node command was found." \
		"Get it from https://nodejs.org and run ./install.sh again." >&2
	exit 1
fi

case $0 in
*/*) root=${0%/*} ;;
*) root=. ;;
esac

exec node "$root/src/main.mjs" "$@"
