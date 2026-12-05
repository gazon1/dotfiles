# mise: версии языков и SDK, заменяет nvm
command -q mise; and mise activate fish | source

# zoxide: умная навигация.
# В статической сборке fish нет $__fish_data_dir, поэтому zoxide не может
# достать cd.fish; копируем встроенную функцию сами — zoxide это учитывает.
if command -q zoxide
    builtin functions --query __zoxide_cd_internal
    or builtin functions --copy cd __zoxide_cd_internal
    zoxide init fish | source
end

# fzf: единственная точка интеграции
command -q fzf; and fzf --fish | source

# atuin: история в SQLite, Ctrl-R
command -q atuin; and atuin init fish | source
