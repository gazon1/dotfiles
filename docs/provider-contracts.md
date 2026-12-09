# MiniMax and Command Code data contracts

What Herdr can show for MiniMax and Command Code, where each value comes from, and what must
be shown as unavailable. This is the discovery result for issue #11 and the contract the Usage
adapter follows.

Checked on 2026-12-07 against MiniMax M Plan documentation, `mmx-cli` 1.0.31,
`command-code` 1.93.4, and the files those programs wrote on this machine. Command Code was
checked again on 2026-12-08 against [CodexBar's Command Code notes](https://github.com/steipete/CodexBar/blob/fb5adb1a53ef4e30bb6e76405c470d92de2103ac/docs/command-code.md)
and its billing fetcher, and against the live `/alpha/billing/*` answers from the key in the
app's environment. Those routes are internal alpha routes with no compatibility promise; they
are used because they are the source the `cmd` CLI and CodexBar read, but a shape change must be
handled as an adapter failure rather than guessed around.

## Result

| Capability | Result | Supported source |
| --- | --- | --- |
| MiniMax plan limits | **Available** | `GET https://www.minimax.io/v1/token_plan/remains` |
| MiniMax plan credits | **Unavailable** | Not in the documented response |
| Command Code plan limits and credits | **Available (alpha)** | `GET https://api.commandcode.ai/alpha/billing/credits` and `/subscriptions` |
| Command Code Provider API token usage | **Not account usage** | Per-response `usage` only |
| Command Code transcript format | **Available format** | Documented session JSONL |
| Command Code active-agent transcript mapping | **Unavailable** | Herdr exposes no provider session id |
| MiniMax transcript format | **Unavailable** | On-disk v2 format is undocumented |
| Timeline live elapsed time and output tokens | **Unavailable** | Would require unsupported screen scraping |

The Usage adapter therefore reads both providers. Command Code's 5h and 7d windows come from the
credits answer. The monthly credits percentage is available when `monthlyCreditsGranted` is in
that answer, or from CodexBar's plan table when it is not. The Timeline adapter can parse a
Command Code transcript when an explicit session id or path is supplied later, but cannot pick
the focused agent's transcript automatically. Live timeline counters remain unavailable.

## MiniMax Usage

### Source and authentication

The official M Plan FAQ documents this request:

```http
GET https://www.minimax.io/v1/token_plan/remains
Authorization: Bearer <M Plan API key>
Accept: application/json
```

The M Plan API key is the subscription key, separate from pay-as-you-go billing. MiniMax's
documentation distinguishes M Plan keys from standard keys and says they cannot be used
interchangeably. The key used for this account starts with `sk-cp-`; the standard key documented
by the same CLI starts with `sk-api-`.

For this account, the running Herdr app process already receives `MINIMAX_API_KEY` in its
environment. The key is inherited from the process environment, not read from `keys.json`,
`settings.json`, layout JSON or Git. A mod must read the variable at runtime, never copy it into
a mod file, and require an app restart after the variable changes.

Checked on 2026-12-08 with the app of 0.1.20: a program the app starts with `exec()` does get
the key - the shell the mod runs reads the same value the app has. The mod therefore reads the
variable in a shell and never passes the key as an argument of a command. `hc exec` was not
checked for this and is not used. The handoff must not fall back to `keys.json`, settings or
Git. The public docs do not specify key rotation or revocation timing, so those also remain
unverified and must not be guessed from the prefix.

`mmx quota show --output json` 1.0.31 also returns this response, but it needs its own login or
a key passed on its command line. Its JSON flag is not documented as a stable quota contract.
The direct endpoint is the smaller integration and avoids passing the key through a child-process
argument.

### Response fields

The response is an object with `base_resp` and `model_remains`. A successful answer has
`base_resp.status_code: 0`. Current rows use these fields:

| Field | Meaning used by the adapter |
| --- | --- |
| `model_name` | Quota bucket, currently `general` or `video` |
| `current_interval_remaining_percent` | Five-hour remaining percentage, 0–100 |
| `current_interval_status` | Numeric status; meaning undocumented |
| `start_time`, `end_time` | Five-hour window bounds, epoch milliseconds |
| `remains_time` | Five-hour time left, milliseconds |
| `current_weekly_remaining_percent` | Weekly remaining percentage, 0–100 |
| `current_weekly_status` | Numeric status; meaning undocumented |
| `weekly_start_time`, `weekly_end_time` | Weekly window bounds, epoch milliseconds |
| `weekly_remains_time` | Weekly time left, milliseconds |
| `*_total_count`, `*_usage_count` | Diagnostic counts; values were `0` on a time-based plan |

The status numbers are recorded but not interpreted. MiniMax documents that the 5-hour and weekly
windows start with first use, last five hours and seven days, and reset independently. Scale plans
have only a weekly window. The endpoint itself does not document its status values or whether the
count fields mean requests, credits or something else.

For Usage, show only the `general` bucket's two percentage windows and reset times. If MiniMax
starts exposing additional model buckets, selecting only `general` would hide them; the adapter
must be updated from a new documented example rather than guessing whether those rows are plan
quota. Do not label
status `1` or `3` until MiniMax documents them. Do not show the `video` row's `100%` as usable
quota: a supported MiniMax CLI bug report records that a `0/0` video bucket with status `3` is
reported as `100%` while generation is rejected as outside the plan (MiniMax-AI/cli#173). Video
quota is therefore unavailable rather than inferred. No credits field is present, so credits are
unavailable.

An interval or weekly reset time in the past means the response is stale; refresh before showing
it. Do not convert a missing percentage into `0` or `100`.

### Errors and refresh

| State | Evidence | Required result |
| --- | --- | --- |
| Missing or invalid key | HTTP 200 with `base_resp.status_code: 1004`, or HTTP 401/403 | Authentication error |
| Network failure | Request does not complete | Network unavailable |
| Request that takes too long | No headers, or no body, within 10 seconds | Timed out |
| Malformed JSON, missing `base_resp`, or a `status_code` that is not a number | Response shape does not match | Malformed response |
| Missing `model_remains` | Response shape does not match | Malformed response |
| HTTP 429 | The provider throttles the request | Rate limited |
| HTTP 5xx | The provider is down | Provider error |
| Successful response with no `general` row | No usable quota bucket | Quota unavailable |
| Row with missing percentage or reset time | No usable value for that window | That window unavailable |

The three results are told apart, because they are not the same thing: `unavailable` is an
answer that carries no quota, `error` is an answer that never arrived, and `ok` is a quota.
An error is never shown as a quota of zero. The status codes of HTTP that are not documented
for this endpoint (429, 5xx) are read as the plain transport failures they are; no MiniMax
quota is inferred from them.

No documented response identifies an unsupported plan. A valid response without a usable
`general` window must therefore render as quota unavailable, not as a guessed plan error.

The endpoint returned HTTP `200` even for the authentication error; callers must check
`base_resp.status_code`. No public rate limit for this quota endpoint was found, and plan request
rate limits are documented as separate from quota. Refresh on open and on a slow timer; do not
poll faster than once per minute, and coalesce overlapping requests. A request is given up on
after ten seconds - the headers and the body together, so that a server that sends its headers
and then hangs is given up on as well; a request that is given up on is a timeout, and not a
network failure. The runtime has no `AbortController`, so a request that hangs cannot be
cancelled: the next poll waits for the request that is running instead of starting a second one
beside it. A window that is not shown is not read at all; a block that was made while it was
hidden asks for its numbers when it is shown. A request that has already begun is not stopped
when the window hides - the runtime cannot cancel it - only the next poll waits for the window.
The polling is one task of the view (`cx.spawn`), so it ends with the block.

A refresh that fails does not throw away the numbers of the last answer that worked: they stay
on screen, marked as stale, with the reason of the failure beside them. A number that is older
than fifteen minutes is shown as stale as well. Fifteen minutes is a policy of the view, not a
promise of the provider: the endpoint says nothing about how long its answer stays true.

Fixtures:

* `docs/tests/fixtures/providers/minimax-remains.json` — sanitized copy of a real successful
  response, with no credential or account identifier.
* `docs/tests/fixtures/providers/minimax-remains-auth-error.json` — real invalid-key shape.

The success fixture's real clock values have already passed. It documents the shape; it is not a
live quota reading.

## Command Code Usage

### Source and authentication

Command Code documents rolling five-hour and weekly caps, monthly credits, and the interactive
`/usage` command. The installed `cmd` 1.93.4 has no top-level `usage` command: `cmd usage` asks
for an interactive TTY. `cmd status --json` reports authentication, version, model and context
window, but no plan, credits, windows or session id. `/usage` is an overlay with no documented
machine-readable output.

The shipped CLI and CodexBar read these billing routes with the account API key:

```http
GET https://api.commandcode.ai/alpha/billing/credits
Authorization: Bearer <Command Code API key>
Accept: application/json
```

```http
GET https://api.commandcode.ai/alpha/billing/subscriptions
Authorization: Bearer <Command Code API key>
Accept: application/json
```

The running Herdr app has `COMMANDCODE_API_KEY` in its environment. That key returned HTTP 200
from both routes on 2026-12-08 and is what the adapter reads at runtime. The documented native
CLI spelling is `COMMAND_CODE_API_KEY`; the native CLI also stores its key in
`~/.commandcode/auth.json` (mode `600`). Those are not needed by this setup and the key is never
passed as a command argument or written by the mod.

The current Herdr session runs `codex -p commandcode`, a Codex harness using Command Code as a
provider. It is not the native `cmd` CLI. A native Command Code transcript must not be assumed to
belong to that agent.

### Response fields

The credits answer has a `credits` object and a `windowLimits` object, either at the root or
nested in `credits`:

| Field | Meaning used by the adapter |
| --- | --- |
| `credits.monthlyCredits` | Monthly grant remaining, in USD |
| `credits.monthlyCreditsGranted` | Monthly grant size, when the answer reports it |
| `credits.purchasedCredits` | Top-up balance; not part of the monthly grant percentage |
| `windowLimits.fiveHour.used`, `.cap`, `.resetAt` | Rolling five-hour usage |
| `windowLimits.weekly.used`, `.cap`, `.resetAt` | Rolling weekly usage |

`used` and `cap` may be numbers or numeric strings. `resetAt` may be epoch seconds, epoch
milliseconds or an ISO date. A cap of zero or less is no window. A window whose reset time has
already passed is not shown.

The subscriptions answer is `{ "success": true, "data": { "planId", "status",
"currentPeriodEnd" } }`; `data: null` is the free tier. The plan sizes the monthly grant when
the credits answer omits `monthlyCreditsGranted`. The table is pinned to
[CodexBar's `CommandCodePlanCatalog.swift`](https://github.com/steipete/CodexBar/blob/fb5adb1a53ef4e30bb6e76405c470d92de2103ac/Sources/CodexBarCore/Providers/CommandCode/CommandCodePlanCatalog.swift)
at commit `fb5adb1a53ef4e30bb6e76405c470d92de2103ac`:

| Plan id | Monthly grant (USD) |
| --- | ---: |
| `individual-go`, `individual-go-v1` | 10 |
| `individual-goat` | 70 |
| `individual-pro` | 30 |
| `individual-pro-v1` | 80 |
| `individual-max` | 150 |
| `individual-ultra` | 300 |

These are copied values, not a runtime lookup: a change in CodexBar's current branch cannot
silently change this adapter. Updating them is a deliberate code and test change tied to a new
pinned commit.

An unknown plan with no reported grant still shows the 5h and 7d windows, but has no monthly
percentage. The monthly row's reset is `currentPeriodEnd` when the subscriptions answer has it.

### Errors and refresh

HTTP 401/403 is an authentication error, 429 is rate limited, any other non-2xx status is a
provider error, a body that does not parse is malformed, and a request that does not finish
within ten seconds is timed out. A failed subscriptions lookup does not discard the credits
answer: the rolling windows still render and the monthly row is omitted unless the credits answer
carries its own grant. The subscriptions request has a separate two-second deadline and runs
beside the credits request, so it cannot hold the rolling windows for the full ten seconds.

These are alpha routes with no published compatibility policy. Do not scrape `/usage`, the Studio
page, or per-request token totals to estimate a plan quota. If the routes change, the adapter
reports the failure instead of inventing a value.

Fixtures:

* `docs/tests/fixtures/providers/commandcode-credits.json` — sanitized successful credits shape.
* `docs/tests/fixtures/providers/commandcode-subscriptions.json` — sanitized active subscription.

## Command Code transcripts

Command Code documents sessions as append-only JSONL. Files live at:

```text
~/.commandcode/projects/<project-slug>/<session-id>.jsonl
```

The first record is a `session` header with `id`, `version`, `timestamp` and `cwd`. Later records
form a tree: `message` records have `id`, `parentId`, timestamp and `message`; model changes,
effort changes and compaction records may also appear. Assistant messages carry `model`, `effort`
and `usage` (`inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `costUsd`).
The current header version observed here is `3`.

`parentId` says which record a record answers. A `parentId` of `null` says that the record is a
root of the tree: it has no parent, and it is not the child of the record before it. A record
that says nothing at all about its parent continues the record before it, because there is nothing
else to say about it. The two are not the same thing, and two roots of the tree are two branches:
the answer of one root is not shown under the question of the other.

Command Code documents per-turn commit: a completed turn is appended when it finishes, and an
interrupted turn does not get a partial assistant record. A user message may survive a failed
turn, leaving the transcript with a user record as its tail. Therefore a file can represent a
completed turn or a failed/incomplete turn ending at the user message, but it cannot show the
assistant output of a turn still in progress. There is no supported live token counter.

The transcript location can be found interactively with `/session-file`, but that is a terminal
screen result, not a machine-readable API. `cmd status --json` does not return a session id.
Herdr's `focused()`, `agents()` and `panes()` expose terminal address, app/program, cwd and
status, but no provider session id. Matching by cwd and newest file would guess whenever more
than one session exists in that directory, so active-agent mapping is unavailable unless the UI
is later given an explicit session id or transcript path.

Files observed here are owned by the user; project directories are mode `755` and transcripts
mode `644`. They can contain prompts and tool output, so readers must not copy them wholesale or
commit them without sanitizing. The fixtures below are synthetic records in the documented
shape, with no real prompt, path, account id, token or session id.

Fixtures:

* `docs/tests/fixtures/providers/commandcode-session-completed.jsonl`
* `docs/tests/fixtures/providers/commandcode-session-incomplete.jsonl`
* `docs/tests/fixtures/providers/commandcode-session-tools.jsonl`
* `docs/tests/fixtures/providers/commandcode-session-records.jsonl`

**Timeline result:** the format is supported for an explicitly selected transcript. Automatic
selection from the focused Herdr agent is unavailable, and a working turn has no readable
in-progress record. An answer belongs to the turn of the message it descends from. The result of
a tool call is not a turn of its own: it belongs to the turn whose model called the tool, and its
text is not the text of the answer. The panel shows the branch of the tree that is alive - the
path from the last record to the root - and not the other branches: their answers were not given
to this conversation.

Several records of the model may answer one question: the model that works in steps writes a
record of its own for each of them, and the records that descend from one question are the
answer of that question. Their text is said in the order of the records, and the calls of the
tools and the results of them are counted and not mixed into it. A record of the person that
holds the result of a tool is not a question of the person, and it does not begin a turn.

The files of the checkpoints and of the prompts are beside the sessions, and are not sessions: a
file of the projects directory is a session because its own first record says so.

The bytes of a transcript are read by a helper of the mod (`session.py`), and not by the panel:
it opens the file, checks that the device and the inode of the file that is open are the ones that
were found, and reads a range of bytes with `os.pread`. It answers in one line of JSON - the text
of the whole lines of the range, the place where the last of them ends, and the state of the lines
(`whole`, `tail`, or `none` when the range holds no whole line at all). The paths of the sessions
are in that JSON, and not in fields that are separated by a tab: a path with a tab or a newline in
its name is not another path.

The same contract holds for the header of a file and for the bytes of it: the file is opened
once, the identity and the size of it come from that file, and the header is read out of it. A
symbolic link is not followed, in the walk of the projects and in the opening of a file: a
session is a file of the projects directory, and not whatever it points at.

The scan of the projects is one walk. It walks the tree once, it takes the newest files first,
and it reads the header of the files until the sessions that the panel wants are found: a file
of the projects directory that is not a session does not count as one, and it does not stop the
walk. The helper is told which record says that a file is a session - the "type" of it - and it
does not know the format of a session by itself. The bound of the files that are looked at is
said when it is reached: the list is not whole, and the panel says so instead of showing a whole
list that is not one.

The tree is not listed again from the beginning at every poll. The helper keeps what it found in
the directories of the projects in a cache of its own, and a directory that has not changed is not
listed again: only the directories that changed are, and the whole tree is looked at again from
time to time. A tree with few directories is walked whole every time: the walk of it is cheap, and
the times of the files of it are fresh. The cache is an economy and not a condition: a cache that
cannot be written or read is not said, and the scan is whole without it. The answer of the scan
says what the walk cost: how many directories were visited, how many of them were listed again,
how many of them were taken from the cache, and how many files of them looked like a candidate.

The times of the files are read again at every scan, and not taken from the cache: a file that was
written to did not change the directory around it, and the newest sessions are the ones whose
files were written to last. The walk of the tree is bounded as well: a tree with more directories
than the budget of the walk is walked in pieces, the walk goes on at the poll that follows, and
the place where it stopped is kept. While the walk is not done the list of the sessions is not
whole, and the answer of the scan says so: a directory that was not visited yet may hold a
session that is newer than the ones that are shown.

A candidate whose header could not be read is not a candidate that is not a session: what the file
is, is not known, and the list of the sessions is not whole because of it. The answer of the scan
says how many files could not be read, and the panel says so instead of showing the list as a
whole one.

A directory that cannot be walked - it may not be read, or one of the directories in it may not
be read - is not an empty list of sessions: the walk fails, and the panel keeps the list it had.
A directory that is not there is an empty list: there are no sessions before the first one is
written. The same holds for a directory whose parent may not be read: the directory of the
sessions cannot even be looked at, and that is not an empty list of sessions.

The walk does not go into a directory whose name begins with a dot: it is not a directory of the
sessions, and the time of the walk is not spent there. The sidecar files of Command Code - the
checkpoints and the prompts - are left out by their name.

The exit codes of the helper say what happened: 0 when the file or the directory was read, 1
when it could not be read, 2 when another file is at the place of the one that was asked for,
3 when the file is shorter than the place of the read, and 4 when the command itself was wrong.
What went wrong is said in the answer of the command, and the kind of it is said with it: a file
that is not there, a file that may not be read, and anything else.

The first read of a transcript starts at its end, and the window grows only when the window cut a
record of the file - a range that holds no whole line and starts in the middle of one. A session
of service records alone, or of records of a kind that is not known, has no turn in it, and it is
not read whole for that reason.

The reader keeps a bound of the records of a transcript, and it cuts the history at the
beginning of a turn: the turn that is shown first keeps its question, and the chain of the
records of it is whole. A turn that is longer than the bound is not cut in the middle: its
question is kept, and the panel is told that the beginning of the history is not shown.

A read of a file is bounded: at most four megabytes are read at once, and the answer says that
there is more of the file to read. The panel reads the rest of it in the polls that follow, and
the work of one poll is bounded too. A file that grew a lot between two polls is not read whole
in one piece, and it is not read in one piece that is bigger than the bound.

The bound of a read and the bound of a record are two things. A record that is bigger than the
bound of a read is read as one line, with the bound of a record - sixteen megabytes - and a record
that is bigger than that is not read: the helper says what the bound is, and the panel says it
too. A record that is not whole yet is read again when it is whole, as any other record is. The
mode "line" of the helper reads one record: it looks for the beginning of the line and reads it
whole, and the place where the next read starts is said with it.

The identity of a conversation and the identity of its file are two things. The device and the
inode say which file is read, and the id of the session and its project say which conversation
it is. A file that was replaced is checked before anything of it is shown: the header of the
file that is there now is read, and a file that holds another session is not shown in the place
of the session that was open. The conversation that was open is not kept when the file holds
another one: the panel says that the file holds another session now.

## MiniMax transcripts

This machine's MiniMax Code v2 stores sessions under:

```text
~/.minimax/v2/sessions/<year>/<month>/<day>/<time>-session_<id>/manifest.json
~/.minimax/v2/sessions/<year>/<month>/<day>/<time>-session_<id>/messages.jsonl
```

There is also an SQLite index at `~/.minimax/v2/sqlite/runtime-state.sqlite`. Directories are
mode `700`; files are mode `600`. `messages.jsonl` contains role/content records and assistant
usage (`input`, `output`, `cacheRead`, `cacheWrite`, `totalTokens`, `cost`), and a finished turn
ends with an assistant record whose `stopReason` is `stop`.

None of this on-disk layout, its schema version, its ownership rules or its update behavior is
documented as a public MiniMax contract. `mcode exec --output-format json` does provide documented
machine-readable usage for a run it just completed, but it does not expose the active session of
an existing terminal and does not provide plan balance. `mcode` also has no documented
machine-readable session lookup equivalent to a session id. Querying the private SQLite index or
choosing a session by cwd and newest file would be unsupported and is rejected.

The v2 files also show in-progress tool work, but that does not make the layout a supported live
source. Only the completed `mcode exec` JSON result is supported, and it describes that invocation,
not the terminal's session.

**Timeline result:** MiniMax transcript parsing and automatic session mapping are unavailable. No
MiniMax transcript fixture is committed because there is no supported format to fixture.

## Herdr metadata boundary

The live Herdr APIs provide enough context for Usage, which is account-wide, but not for a
provider transcript:

* `focused()` gives space, tab, pane, terminal, agent and cwd.
* `agents()` gives terminal address, app/program, title, status and timestamps.
* `panes()` gives terminal address, cwd and branch.
* `terminals()` can expose the foreground argv, but neither argv nor these records contains a
  MiniMax or Command Code session id.

Provider name alone cannot distinguish two sessions in one project, and cwd cannot distinguish
them either. A future Timeline needs an explicit session identity source; screen scraping the
CLI prompt or `/session-file` output does not count as one.

## Implementable features

| UI feature | Can implement now |
| --- | --- |
| MiniMax `general` 5-hour and weekly remaining percentages | Yes, from the official endpoint |
| MiniMax reset times | Yes, from epoch-millisecond bounds |
| MiniMax credits | No; render unavailable |
| MiniMax `video` quota | No; do not show its misleading percentage |
| Command Code 5-hour and weekly limits, and reset times | Yes, from the alpha billing routes |
| Command Code monthly credits percentage | Yes, when the grant is reported or the plan is known |
| Command Code Provider API per-request token totals | Only for requests the app itself makes; never as plan usage |
| Command Code completed-turn timeline for an explicit transcript | Yes, format is documented |
| Command Code focused-agent timeline | No; no session id mapping |
| MiniMax timeline | No; on-disk format is undocumented |
| Live elapsed time or output tokens for either provider | No; render unavailable |

## What reads this

The Usage block of the sidebar (`dot_config/herdr-app/mods/over9k-usage`) reads this and nothing else.
`providers.js` turns a MiniMax answer into its two windows and a Command Code answer into its two
rolling windows plus the monthly grant when it can be sized. The keys are read from the
environment of the app, as described here. Every provider answers with the same result -
`{ provider, status, reason, updatedAt, limits }` - and `status` is one of `ok`,
`unavailable` or `error`, as the table above says. The view keeps the numbers of the last
answer that worked when a refresh fails, and marks them as stale. There is no `plan` field:
no supported source names the plan, so there is nothing to show.

The ten seconds of the table above are the deadline of the mod waiting for an answer, not a
cancellation of the request: the app's `fetch` has no `AbortSignal`, and its own transport
gives a request up after thirty seconds. A request that is given up on stays running until it
ends by itself, and the next poll waits for that request instead of starting a second one
beside it.

The reset time of a window is compared with the moment the answer arrived, not with the moment
the request was sent: a window that ended while the answer was on its way is over and is not
shown.

A window whose reset time has passed while the numbers are on screen is left out of the row
instead of being shown as a minute that is left, and a provider whose windows are all over says
that its quota has reset. The next answer says what the quota is again.

## References

* MiniMax M Plan FAQ: <https://platform.minimax.io/docs/m-plan/faq>
* MiniMax usage rules: <https://platform.minimax.io/docs/m-plan/usage-rules>
* MiniMax CLI and quota command: <https://platform.minimax.io/docs/m-plan/minimax-cli>
* MiniMax video quota inconsistency: <https://github.com/MiniMax-AI/cli/issues/173>
* Command Code usage limits: <https://commandcode.ai/docs/resources/usage-limits>
* Command Code sessions: <https://commandcode.ai/docs/sessions>
* Command Code headless JSON output: <https://commandcode.ai/docs/headless>
* Command Code Provider API: <https://commandcode.ai/docs/provider>

