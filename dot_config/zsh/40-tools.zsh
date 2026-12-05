# zoxide: умная навигация
if command -v zoxide >/dev/null 2>&1; then
  eval "$(zoxide init zsh)"
fi

# fzf: единственная точка интеграции (без .fzf.zsh и OMZ-плагина)
if command -v fzf >/dev/null 2>&1; then
  eval "$(fzf --zsh)"
fi

# atuin: история в SQLite, Ctrl-R
if command -v atuin >/dev/null 2>&1; then
  eval "$(atuin init zsh)"
fi
