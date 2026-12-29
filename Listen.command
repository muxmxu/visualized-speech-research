#!/bin/zsh
set -eu
exec "${0:A:h}/VSR.command" listen "$@"
