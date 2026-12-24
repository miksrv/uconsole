#!/bin/sh
# Render lid-card.html to lid-card.pdf (Letter) with headless Chrome on the Mac.
# Print the PDF at 100 % ("Actual size"), not "Fit to page".
set -e
cd "$(dirname "$0")"
CHROME=${CHROME:-"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}
"$CHROME" --headless --disable-gpu --no-pdf-header-footer --allow-file-access-from-files \
    --print-to-pdf="$PWD/lid-card.pdf" "file://$PWD/lid-card.html" 2>/dev/null
echo "$PWD/lid-card.pdf"
