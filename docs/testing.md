# Tests

The mods under `dot_config/herdr-app/mods` are checked by two different things. The pure Node
suite is the one that runs everywhere; `herdr-app check` and the window itself are the local
ones, and neither replaces the suite.

## The pure suite

    npm test

That is `docs/tests/run.mjs`: it finds every committed `*.test.mjs` in the checkout and runs
it with Node's built-in runner (`node --test`). Nothing is installed, no test needs the
network, the Herdr window, the home directory or GitHub credentials, and the tests that use Git
make their own temporary repositories and remove them again.

One file at a time:

    node --test dot_config/herdr-app/mods/git-panel-gpt/discard.test.mjs

## The local checks

`herdr-app check` loads a mod in Herdr's own engine and says what is wrong with it. It needs
Herdr, so it stays on this machine. After `chezmoi apply`:

    herdr-app check ~/.config/herdr-app/mods/git-panel-gpt

The window itself is the smoke test no automated suite can replace: a click through the panel, a
drag of a tab, a commit. `herdr-app shot` saves the frame, `herdr-app status` says what the
window shows.

## The harness

`docs/tests/mod-view.mjs` runs a mod's view methods with an isolated Herdr host: the test
supplies only the services the interaction uses, so no owner's app state or CLI is read. It is
vendored from [herdr-powertools](https://github.com/stefanoginella/herdr-powertools)
(`docs/tests/mod-view.mjs`, Apache-2.0), the project these mods come from.

`docs/tests/fixtures/document.md` is the document the Markdown tests read: links, a link
definition, pictures on their own lines, and enough text for a search to find more than three
hundred matches.

`docs/tests/fixtures/herdr-keys.json` is the keymap the running Herdr app made of
`dot_config/herdr-app/keys.json`: every binding the app parsed, with the section it read it in.
The shortcut tests check the bindings against that answer, so a binding the app would not take
is caught without a keyboard. When `keys.json` changes, take the keymap down again with the
probe in `docs/tests/keyprobe`:

    cp -r docs/tests/keyprobe ~/.config/herdr-app/mods/keyprobe
    herdr-app do mod.open:keyprobe
    cp /tmp/herdr-keys-*.json docs/tests/fixtures/herdr-keys.json
    rm -r ~/.config/herdr-app/mods/keyprobe

What no test can do here is press the keys: this machine runs Wayland, where a key is not sent
from the outside, and `/dev/uinput` is the root's. The keys themselves are still to be tried by
hand, in the contexts the shortcut tests name.

## CI

`.github/workflows/checks.yml` runs `npm test` on every pull request and on every push to
`main`: the same command, the same suite, on Linux. It also checks that the shell of the mods
parses (`sh -n`). These dotfiles are for Linux: there is no other system to run them on, and
the mods keep no code for one.

## The shell of the mods

The file operations of the Explorer and the save of the Search and of the editor are shell
scripts, and they are files of their own:

    dot_config/herdr-app/mods/file-explorer/scripts/{move,make,copy}.sh
    dot_config/herdr-app/remote-save.sh

The save of a file on another machine is one script for both mods that save a file: the file
editor and the project search read the same one, in the home of the app, so that they cannot
drift apart. It needs flock, which is part of util-linux and is on every Linux: a machine
without it cannot save a file this way, and says so.

The mod reads them when it needs them, so they can be read, changed and checked as shell, and
not as a string in a JavaScript file. They can also be run by hand, on a folder of one's own,
without Herdr:

    sh -n dot_config/herdr-app/mods/file-explorer/scripts/copy.sh
    sh dot_config/herdr-app/mods/file-explorer/scripts/copy.sh /tmp/a.txt /tmp "a" .txt 0

What each script answers is written at the top of it: the arguments, and the number it exits
with.
