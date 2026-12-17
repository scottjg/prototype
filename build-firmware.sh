#!/bin/bash
# Recreate the initial image with the same compiler and runtime as the editor.
set -eu
cd "$(dirname "$0")"
cp firmware/main/main.c site/main.c
node tools/prebuild.mjs
