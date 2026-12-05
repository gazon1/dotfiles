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
