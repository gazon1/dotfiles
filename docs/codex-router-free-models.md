# Codex with Command Code free models (via codex-router)

Codex's direct Responses-API path cannot run goals on Command Code: the gateway
rejects the goal turn's internal `goal_objective` tool output (an orphan
`function_call_output` with no `call_id`) with a generic `invalid_request_error`.
`codex-router` sits between Codex and the provider, translates the request, and
rewrites that item into ordinary readable history.

One more trap remains on the router's default Chat Completions route: some
Command Code models (Beam 1.0 Contributor) reject **any** assistant/tool
history on `/chat/completions`, so a goal turn still fails there. The provider's
native `/responses` route accepts that history, so this repo configures the
`commandcode` provider as per-model Responses endpoints. With that, goals work
on Beam, Flint, Glyph and SubQ.

## One-time setup

1. Install and start [codex-router](https://github.com/duolahypercho/codex-router)
   (its installer wires the router into Codex's config):

       curl -fsSL https://raw.githubusercontent.com/duolahypercho/codex-router/main/install.sh \
         | sh -s -- --target codex --guided

   If the installer stops because another tool owns `mmx-model-catalog.json`,
   re-run setup with `--adopt-native-catalog` (and an absolute catalog path).

2. Give it the Command Code key and enable the provider:

       ./bin/provider-key commandcode set     # paste the key from Command Code
       ./bin/providers enable commandcode

3. Switch the provider to per-model Responses endpoints (idempotent, backs up
   the provider file first):

       scripts/commandcode-per-model-endpoints.sh

4. Apply these dotfiles. `dot_codex/codex-router/modify_user-models.json`
   merges the free models into `~/.codex/codex-router/user-models.json` without
   touching other entries, and `dot_codex/commandcode-router.config.toml` is the
   Codex profile:

       chezmoi apply
       codex-router refresh-catalog

   The refresh drops Codex's native entries while Codex is signed out; if you
   rely on them, rebuild the merged catalog with native entries included.

5. Restart the router and Codex (Codex reads the model catalog only at startup).

## Free models

| Model | Route | Goal turns |
| --- | --- | --- |
| SubQ Savant 1.4 (FREE), default | `commandcode/subquadratic/subq-savant-1.4:free` | works |
| Glyph Cluster (FREE) | `commandcode/stealth/glyph-cluster:free` | works |
| Flint 1.1 (FREE) | `commandcode/recursive/flint-v1.1:free` | works |
| Beam 1.0 Contributor (FREE) | `commandcode/reflection/beam-contributor:free` | works on `/responses` only |
| Muse Ember 1.1 (FREE) | `commandcode/meta/muse-ember-1.1:free` | region-blocked here |

Muse Ember is listed but answers `model_region_unavailable` outside its regions.

## Running

Interactive, with the profile this repo manages:

    codex -p commandcode-router

If Codex opens its **ChatGPT sign-in screen** instead of the TUI, the
`codex-router` provider still has `requires_openai_auth = true` (the router's
managed block sets it). `scripts/commandcode-per-model-endpoints.sh` flips it to
`false` in the managed block, and the profile in this repo also redefines the
provider with the flag off. The router must be running
(`codex-router start`, or `./bin/start --foreground` from the checkout), or
Codex just retries "waiting for network".

Or pick a model from the picker (`/model`) in any Codex session that uses the
`codex-router` provider, or one-shot it:

    codex exec -p commandcode-router -m 'commandcode/recursive/flint-v1.1:free' "say hi"

Goals (`/goal ...`) work on these routes; on the direct `commandcode` provider
they do not.
