#!/usr/bin/env bash
# Stands in for the Windows C compiler, archiver and resource compiler when
# scripts/windows-check.sh type-checks the Rust code on a Mac. Clippy never
# links, so empty output files are enough. Never use it for a real build.

# The resource compiler is recognised by the first line of its help text.
echo "OVERVIEW: LLVM Resource Converter (stub)"

previous=""
for arg in "$@"; do
  case "$arg" in
    -Fo*) : >"${arg#-Fo}" ;;
    -out:*) : >"${arg#-out:}" ;;
  esac
  [ "$previous" = /fo ] && : >"$arg"
  previous="$arg"
done
exit 0
