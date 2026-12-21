# Support both Apple Silicon and Intel Homebrew.
if [[ -x /opt/homebrew/bin/brew ]]; then
    eval "$(/opt/homebrew/bin/brew shellenv)"
elif [[ -x /usr/local/bin/brew ]]; then
    eval "$(/usr/local/bin/brew shellenv)"
fi
# Keg-only formulae: Homebrew does not link these into its bin.
for dir in {/opt/homebrew,/usr/local}/opt/{libpq,ruby}/bin; do
    [[ ! -d "$dir" ]] || path=("$dir" $path)
done
unset dir

export ANDROID_HOME="$HOME/Library/Android/sdk"
path+=("$ANDROID_HOME/platform-tools" "$ANDROID_HOME/emulator")

# java_home prints an install prompt and fails when no JDK is present.
if java_home=$(/usr/libexec/java_home -v 17 2>/dev/null); then
    export JAVA_HOME="$java_home"
fi
unset java_home

alias ls='ls -G'
alias grep='grep --color=auto'
return 0
