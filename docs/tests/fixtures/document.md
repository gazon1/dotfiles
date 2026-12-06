# Fixture document

A document the Markdown tests read: it has links, a link definition, pictures on their own
lines, and enough text for a search to find more than three hundred matches. The editor
reads a document like this one; see https://example.com/editor for what it does with it.

[guide]: https://example.com/guide

Read [the guide][guide] before changing the editor.

![The panel](docs/images/panel.png)

The editor keeps every selection, every marked word and every open tab in the state it was left in. A search that finds more than three hundred matches is still drawn, and the active match stays visible. Every preview of an image is measured against the text around it, so a mark never crosses the picture. The preview of a remote file is opened beside its text and follows the text wherever it goes. A file that is asked for aside opens on the other side of the split, which is then made for it.

When a tab is dragged to an edge it lands on a new side, and the side it left is taken with it. A close that waits for an answer goes back to a file that is still there, and Escape cancels it. The commit message is a field of its own, and the body of the message can have more than one line. A staged file and an unstaged file are listed apart, and their numbers are counted per file. The graph of the repository is drawn lane by lane, and a branch that moved is marked as moved.

A remote that is gone is said to be gone, and a tag that was never fetched is not asked for again. Every request that runs against the network is cut off after two minutes, so a panel never waits forever. The list of the commits is read page by page, and the page that is near the end is read by itself. A change that was made in another machine is merged in the view, and the view says what it could not do. The shortcuts of the editor are the ones the terminal had, so a key does what it always did.

A file that is being written is not read again until the write is done, and the old text is kept. The preview of a picture is a separate page, and closing the text takes the page with it. Every line of the diff keeps its own number on its own side, so a note finds its line again. A staged hunk is applied on its own, and the final newline of the file is left as it was. The text that wraps is wrapped at a nearby space, and a long token is split without losing a character.

An accent, an emoji or a surrogate pair is never split in half by the wrap, and the marks stay on the text. The style of a piece of text is clipped at a visual break, and its marks are not changed by the clip. A side that is left empty goes, and the side it was beside comes back with what it showed. The state of the editor is kept between runs, and what is opened is brought back as it was left. A draft is kept for every file that has one, and the machine it belongs to is part of its name.

The writer of a message can be chosen, and the choice is kept for the next commit. A file that cannot be read is said so, and the panel does not try it again on every tick. The panel reads the repository only while it is on screen, and it writes only what it was told to write.

![The graph](docs/images/graph.png)

The graph is drawn from the commits that were read, and the lanes are the branches that are on them.

![The diff](docs/images/diff.png)

The diff is drawn in two layouts, and each of them keeps the numbers of its own side.
