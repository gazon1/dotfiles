# Создать директорию и перейти в неё
mkcd() {
  mkdir -p -- "$1" && cd -- "$1"
}

# Подняться на N уровней вверх: up 3
up() {
  local levels="${1:-1}"
  cd "$(printf '../%.0s' {1..$levels})"
}

# Занят ли порт: checkport 8080
checkport() {
  local port="${1:-8080}"
  if ss -H -tulpn "sport = :$port" | grep -q .; then
    ss -H -tulpn "sport = :$port"
  else
    print "Порт $port свободен"
  fi
}

# Удаление с показом цели и подтверждением
rmi() {
  (( $# )) || { print -u2 "usage: rmi <path>..."; return 1 }
  command ls -dFCs -- "$@"
  read -q "?Удалить? [y/N] " || { print; return 1 }
  print
  command rm -rf -- "$@"
}

# Прокси для корпоративных/локальных нужд
proxy_on() {
  export HTTPS_PROXY=http://127.0.0.1:3128
  export HTTP_PROXY=http://127.0.0.1:3128
  export NO_PROXY=localhost,127.0.0.1,::1
}

proxy_off() {
  unset HTTPS_PROXY HTTP_PROXY NO_PROXY
}

# Запуск CLI через прокси
pmcode() { proxy_on && mcode "$@" }
pcmd()   { proxy_on && CMD_ZDR=0 npx cmd --yolo "$@" }
ccmd()   { CMD_ZDR=0 npx cmd --yolo "$@" }

# Показать изменения, закоммитить всё и запушить
gt() {
  git status --short || return
  git add -A || return
  git commit -m "${1:-.}" || return
  git push
}

# Поиск файла по имени в текущем дереве (не путать с бинарником fd — его не затеняем)
ff() {
  find . -type f -iname "*$1*"
}

# Поиск директории по имени (fd-find занят бинарником)
fdir() {
  find . -type d -iname "*$1*"
}

# Последние N команд (h 20)
h() {
  history | tail -n "${1:-20}"
}

# Поиск по истории
hgrep() {
  history | grep "$1"
}

# Размер директории (dirsize /path/to/dir)
dirsize() {
  du -sh "${1:-.}"
}

# Универсальная распаковка архивов
extract() {
  if [ -f "$1" ]; then
    case "$1" in
      *.tar.bz2) tar xjf "$1" ;;
      *.tar.gz)  tar xzf "$1" ;;
      *.bz2)     bunzip2 "$1" ;;
      *.rar)     unrar x "$1" ;;
      *.gz)      gunzip "$1" ;;
      *.tar)     tar xf "$1" ;;
      *.tbz2)    tar xjf "$1" ;;
      *.tgz)     tar xzf "$1" ;;
      *.zip)     unzip "$1" ;;
      *.7z)      7z x "$1" ;;
      *)         print -u2 "unknown archive format: $1"; return 1 ;;
    esac
  else
    print -u2 "not a regular file: $1"
    return 1
  fi
}

# IP домена
ipinfo() {
  dig +short "$1"
}

# Очистка терминала, включая scrollback
cls() {
  clear && printf '\e[3J'
}
