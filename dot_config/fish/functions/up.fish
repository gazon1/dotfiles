function up --description 'Подняться на N уровней вверх: up 3'
    set -l levels 1
    test (count $argv) -ge 1; and set levels $argv[1]

    if not string match -rq '^[0-9]+$' -- $levels
        echo "usage: up [levels]" >&2
        return 1
    end

    for _ in (seq $levels)
        cd ..; or return 1
    end
end
