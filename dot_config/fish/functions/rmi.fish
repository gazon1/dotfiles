function rmi --description 'Удаление с показом цели и подтверждением'
    if test (count $argv) -eq 0
        echo "usage: rmi <path>..." >&2
        return 1
    end

    command ls -dFCs -- $argv
    read -n 1 -P 'Удалить? [y/N] ' answer
    echo

    test "$answer" = y; or return 1
    command rm -rf -- $argv
end
