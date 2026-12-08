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

**Timeline result:** the format is supported for an explicitly selected transcript. Automatic
selection from the focused Herdr agent is unavailable, and a working turn has no readable
in-progress record.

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

The Usage block of the sidebar (`dot_config/herdr-app/mods/usage`) reads this and nothing else.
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

