#!/bin/bash
set -e
cd "$(dirname "$0")/.."
if ! command -v idf.py >/dev/null; then
  if [[ -d "$HOME/.espressif/python_env/idf5.5_py3.14_env" ]]; then
    export IDF_PYTHON_ENV_PATH=$HOME/.espressif/python_env/idf5.5_py3.14_env
    export PATH="$IDF_PYTHON_ENV_PATH/bin:$PATH"
  fi
  source "${IDF_PATH:-$HOME/.espressif/v5.5.5/esp-idf}/export.sh" >/dev/null
fi
export IDF_TARGET=esp32s3
(cd runtime && idf.py build)
python3 tools/pack-runtime.py
./build-firmware.sh
