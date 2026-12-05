# PATH: fish_add_path сам убирает дубликаты
fish_add_path --global --prepend \
    $HOME/.local/bin \
    $HOME/bin \
    $HOME/.cargo/bin \
    $HOME/.local/share/mise/shims

set -gx EDITOR nvim
set -gx VISUAL nvim
set -gx JAVA_HOME /usr/lib/jvm/java-25-openjdk
set -gx ANDROID_HOME $HOME/Android/Sdk

# Секреты и машинные пути. Файл в .chezmoiignore — в git не попадает.
test -r $HOME/.config/secrets.env; and source $HOME/.config/secrets.env

fish_add_path --global --prepend \
    $JAVA_HOME/bin \
    $ANDROID_HOME/platform-tools \
    $ANDROID_HOME/emulator \
    $HOME/.maestro/bin \
    $HOME/.minimax-code/bin
    $HOME/.opencode/bin
