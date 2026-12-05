# Базовое окружение: PATH и переменные SDK.
# typeset -U убирает дубликаты, включая унаследованные от родительского shell.
typeset -U path PATH

export EDITOR=nvim
export VISUAL=nvim

export JAVA_HOME=/usr/lib/jvm/java-25-openjdk
export ANDROID_HOME="$HOME/Android/Sdk"

path=(
  "$HOME/.local/bin"
  "$HOME/bin"
  "$HOME/.cargo/bin"
  "$HOME/.pub-cache/bin"
  "$HOME/flutter/bin"
  "$JAVA_HOME/bin"
  "$ANDROID_HOME/platform-tools"
  "$ANDROID_HOME/emulator"
  "$HOME/.maestro/bin"
  "$HOME/.minimax-code/bin"
  "$HOME/.opencode/bin"
  "$HOME/.antidote"
  $path
)

# Секреты и машинные пути. Файл в .chezmoiignore — в git не попадает.
[[ -r "$HOME/.config/secrets.env" ]] && source "$HOME/.config/secrets.env"

# mise: версии языков и SDK, заменяет nvm.
# Обязательно до prompt-модуля: starship, atuin, fd, ouch установлены через mise.
if command -v mise >/dev/null 2>&1; then
  eval "$(mise activate zsh)"
fi
