#!/bin/sh
set -eu

# sudo invokes this helper only when its normal authorization timestamp is
# unavailable. The password is returned directly to sudo and is never stored.
exec /usr/bin/osascript -e '
on run argv
    set promptText to "Desktop Commander needs administrator permission to run its MCP Worker." & return & return & "Enter your macOS login password. The password is passed directly to sudo and is not saved."
    set response to display dialog promptText default answer "" with hidden answer buttons {"Cancel", "Continue"} default button "Continue" cancel button "Cancel" with title "Desktop Commander"
    return text returned of response
end run
'
