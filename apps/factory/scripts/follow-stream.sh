#!/bin/sh
while [ ! -s {{RUN_DIR}}/pid ]; do sleep 0.2; done
exec tail -n +"$1" -F --pid="$(cat {{RUN_DIR}}/pid)" {{RUN_DIR}}/stream.jsonl
