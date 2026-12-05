function gt --description 'Показать изменения, закоммитить всё и запушить'
    git status --short; or return
    git add -A; or return

    set -l msg .
    test (count $argv) -ge 1; and set msg $argv[1]

    git commit -m $msg; or return
    git push
end
