if status is-interactive
    # файлы и просмотр
    abbr --add ls 'eza --icons=auto --group-directories-first'
    abbr --add ll 'eza -l --icons=auto --group-directories-first'
    abbr --add la 'eza -la --icons=auto --group-directories-first'
    abbr --add lt 'eza --tree --level=2 --icons=auto'
    abbr --add cat 'bat --paging=never'
    abbr --add vim nvim

    # навигация
    abbr --add .. 'cd ..'
    abbr --add ... 'cd ../..'

    # git
    abbr --add gs 'git status --short --branch'
    abbr --add gl 'git log --oneline --graph -15'

    # docker
    abbr --add dco 'docker compose'
    abbr --add drest 'sudo systemctl restart docker'
    abbr --add lzd 'lazydocker'
    abbr --add dclean 'docker system prune -f && docker image prune -f'

    # dnf: не затеняем системные имена
    abbr --add dnfup 'sudo dnf upgrade -y'
    abbr --add dnfin 'sudo dnf install'
    abbr --add dnfrem 'sudo dnf remove'
    abbr --add dnfsearch 'dnf search'

    # сеть и диагностика
    abbr --add check_wifi 'ping 8.8.8.8'
    abbr --add restart_wifi 'sudo systemctl restart NetworkManager'
    abbr --add myip 'curl -s https://api.ipify.org'
    abbr --add ports 'ss -tulpn'
    abbr --add psg 'pgrep -af'
    abbr --add show_ip 'curl -s https://ipinfo.io/ip'
end
