#!/bin/bash
cd "$(dirname "$0")"
if command -v python3 >/dev/null 2>&1; then
  python3 casetracker.py
else
  echo ""
  echo "  Python 3 was not found. Install it from https://www.python.org/downloads/"
  echo "  or run:  xcode-select --install"
  echo ""
  read -n 1 -s -r -p "Press any key to close..."
fi
