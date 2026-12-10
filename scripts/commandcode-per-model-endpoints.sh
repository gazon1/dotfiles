#!/bin/sh
# Make the codex-router `commandcode` provider a per-model Responses endpoint.
#
# Why: the router normally routes Command Code through LiteLLM to
# /chat/completions, but some Command Code models (Beam 1.0 Contributor, for
# one) reject any assistant/tool history there, so Codex goal turns fail with
# "The provider rejected this request". The provider's native /responses route
# accepts that history. Setting the provider to per-model endpoints lets each
# model declare `protocol: openai-responses` (see modify_user-models.json).
#
# Idempotent: re-running is a no-op once applied. A backup of the original
# provider file is kept next to it.
set -eu
CHECKOUT=${CODEX_ROUTER_CHECKOUT:-$HOME/.local/share/codex-router}
FILE="$CHECKOUT/config/commandcode/commandcode.json"
[ -f "$FILE" ] || { echo "codex-router checkout not found: $FILE" >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "node is required" >&2; exit 1; }
CODEX_CONFIG_PATH=${CODEX_CONFIG:-$HOME/.codex/config.toml}
CALLER_SECRET_PATH="${CALLER_SECRET:-$HOME/.codex/codex-router/caller-secret}"

exec node -e '
const fs = require("fs");
const file = process.argv[1];
const configFile = process.argv[2];
const secretFile = process.argv[3];
const doc = JSON.parse(fs.readFileSync(file, "utf8"));
const provider = (doc.providers || []).find((p) => p.id === "commandcode");
if (!provider) { console.error("commandcode provider missing"); process.exit(1); }
let changed = false;
if (provider.perModelEndpoint !== true || provider.authMode !== "per-model") {
  const backup = file + ".before-per-model-endpoints";
  if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
  provider.perModelEndpoint = true;
  provider.authMode = "per-model";
  delete provider.baseUrl;
  delete provider.baseUrlEnv;
  delete provider.credential;
  // The Messages variant must be removed along with the provider-level credential;
  // its models are unused by this setup.
  doc.providers = doc.providers.filter((p) => p.id !== "commandcode-messages");
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + "\n");
  changed = true;
  process.stdout.write("commandcode provider switched to per-model Responses endpoints\n");
} else {
  process.stdout.write("commandcode provider already uses per-model endpoints\n");
}
// The managed provider block sets requires_openai_auth = true, which makes the
// Codex TUI open its ChatGPT sign-in screen even though the router is a local
// endpoint. Flip it inside the managed block only. The block also publishes a
// bare /v1 URL, but the router requires its caller capability in the path, so
// point both the managed openai_base_url and the provider base_url at the
// capability URL taken from the caller secret of the router.
if (configFile && fs.existsSync(configFile)) {
  let text = fs.readFileSync(configFile, "utf8");
  let capabilityUrl;
  if (secretFile && fs.existsSync(secretFile)) {
    const secret = fs.readFileSync(secretFile, "utf8").trim();
    if (secret) capabilityUrl = `http://127.0.0.1:4202/_codex-router/${secret}/v1`;
  }
  const before = text;
  if (capabilityUrl) {
    text = text.replace(/openai_base_url = "http:\/\/127\.0\.0\.1:4202(?:\/_codex-router\/[A-Za-z0-9_-]+)?\/v1"/,
      `openai_base_url = "${capabilityUrl}"`);
    const s = text.indexOf("# BEGIN codex-router-provider-managed");
    const e = text.indexOf("# END codex-router-provider-managed");
    if (s !== -1 && e > s) {
      const block = text.slice(s, e).replace(/base_url = "http:\/\/127\.0\.0\.1:4202(?:\/_codex-router\/[A-Za-z0-9_-]+)?\/v1"/,
        `base_url = "${capabilityUrl}"`);
      text = text.slice(0, s) + block + text.slice(e);
    }
  }
  const start = text.indexOf("# BEGIN codex-router-provider-managed");
  const end = text.indexOf("# END codex-router-provider-managed");
  if (start !== -1 && end > start) {
    const block = text.slice(start, end);
    if (block.includes("requires_openai_auth = true")) {
      const fixed = block.replace("requires_openai_auth = true", "requires_openai_auth = false");
      text = text.slice(0, start) + fixed + text.slice(end);
      process.stdout.write("codex-router provider: requires_openai_auth set to false\n");
    } else if (!block.includes("requires_openai_auth")) {
      const fixed = block.replace(/(wire_api = "responses"\n)/, "$1requires_openai_auth = false\n");
      text = text.slice(0, start) + fixed + text.slice(end);
      process.stdout.write("codex-router provider: requires_openai_auth added as false\n");
    }
  }
  if (text !== before) {
    fs.writeFileSync(configFile, text);
    changed = true;
    process.stdout.write("codex-router provider: base URL points at the caller capability\n");
  }
}
if (!changed) process.stdout.write("nothing to change\n");
' "$FILE" "$CODEX_CONFIG_PATH" "$CALLER_SECRET_PATH"
