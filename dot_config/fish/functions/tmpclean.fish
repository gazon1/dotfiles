function tmpclean --description 'Освободить место в /tmp: удалить записи старше N минут (по умолчанию 60)'
    set -l root /tmp
    set -l older 60
    set -l dry 0
    set -l yes 0

    set -l args $argv
    while set -q args[1]
        set -l arg $args[1]
        set -e args[1]
        switch $arg
            case -n --dry-run
                set dry 1
            case -y --yes
                set yes 1
            case '--older-than=*'
                set older (string replace -- '--older-than=' '' $arg)
            case --older-than
                # The value is the next word: a missing one is an error.
                set -q args[1]; or begin
                    echo 'tmpclean: --older-than needs a number of minutes' >&2
                    return 1
                end
                set older $args[1]
                set -e args[1]
            case -h --help
                echo 'usage: tmpclean [-n|--dry-run] [-y|--yes] [--older-than <minutes>]'
                return 0
            case '*'
                echo "tmpclean: unknown option: $arg" >&2
                return 1
        end
    end

    if not string match -rq '^[0-9]+$' -- $older
        echo "tmpclean: --older-than is a number of minutes, not '$older'" >&2
        return 1
    end

    # What may be removed: the entries of /tmp that belong to me and were not
    # touched for a while. -P never follows a symlink, and a symlink is removed
    # as a link (rm -rf removes the link, never its target). The scratchpad of
    # this agent session is kept.
    set -l match -P $root -mindepth 1 -maxdepth 1 -user (id -u) -mmin +$older
    if test -n "$COMMANDCODE_SCRATCHPAD"
        set match $match ! -path $COMMANDCODE_SCRATCHPAD
    end

    set -l targets (find $match -print0 | string split0)
    if test (count $targets) -eq 0
        echo "nothing in $root is older than $older minutes"
        return 0
    end

    # One traversal for both the total and the biggest entries. -x stays on the
    # filesystem of /tmp: the size of a mounted filesystem is not space this
    # command frees.
    set -l sizes (find $match -print0 | xargs -0 du -skx 2>/dev/null)
    set -l kb (printf '%s\n' $sizes | awk '{s+=$1} END{printf "%d", s}')
    printf '%d entries older than %d minutes, about %.1f MiB:\n' \
        (count $targets) $older (math "$kb / 1024")
    printf '%s\n' $sizes | sort -rn | head -n 10 | while read -l size p
        printf '%8s KiB  %s\n' $size $p
    end

    test $dry -eq 1; and return 0

    if test $yes -eq 0
        read -n 1 -P 'Удалить? [y/N] ' answer
        echo
        test "$answer" = y; or return 1
    end

    # The same predicate at the moment of the removal: a file that appeared
    # between the listing and now is younger than the age limit. A mount point
    # is skipped: rm -rf would delete the files of the mounted filesystem.
    find $match -exec sh -c 'for p; do mountpoint -q -- "$p" || rm -rf -- "$p"; done' sh {} + 2>/dev/null
    echo "done"
end
