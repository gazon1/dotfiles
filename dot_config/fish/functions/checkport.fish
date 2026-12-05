function checkport --description 'Занят ли порт: checkport 8080'
    set -l port 8080
    test (count $argv) -ge 1; and set port $argv[1]

    if not string match -rq '^[0-9]+$' -- $port
        echo "invalid port" >&2
        return 1
    end

    set -l listeners (ss -H -tulpn "sport = :$port")
    if test -n "$listeners"
        echo $listeners
    else
        echo "Порт $port свободен"
    end
end
