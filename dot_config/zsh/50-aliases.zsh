# --- файлы и просмотр ---
alias ls='eza --icons=auto --group-directories-first'
alias ll='eza -l --icons=auto --group-directories-first'
alias la='eza -la --icons=auto --group-directories-first'
alias lt='eza --tree --level=2 --icons=auto'
alias cat='bat --paging=never'
alias vim='nvim'

# --- навигация ---
alias ..='cd ..'
alias ...='cd ../..'

# --- git ---
alias gs='git status --short --branch'
alias gl='git log --oneline --graph -15'

# --- docker ---
alias dco='docker compose'
alias drest='sudo systemctl restart docker'
alias lzd='lazydocker'
alias dclean='docker system prune -f && docker image prune -f'

# --- dnf: не затеняем системные имена update/install/remove/search ---
alias dnfup='sudo dnf upgrade -y'
alias dnfin='sudo dnf install'
alias dnfrem='sudo dnf remove'
alias dnfsearch='dnf search'

# --- сеть и диагностика ---
alias check_wifi='ping 8.8.8.8'
alias restart_wifi='sudo systemctl restart NetworkManager'
alias myip='curl -s https://api.ipify.org'
alias ports='ss -tulpn'
alias psg='pgrep -af'
alias show_ip='curl -s https://ipinfo.io/ip'
