function mkcd --description 'Создать директорию и перейти в неё'
    if test (count $argv) -ne 1
        echo "usage: mkcd <directory>" >&2
        return 1
    end
    mkdir -p -- $argv[1]; and cd -- $argv[1]
end
