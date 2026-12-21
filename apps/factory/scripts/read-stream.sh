#!/bin/sh
[ -e {{RUN_DIR}}/stream.jsonl ] && exec tail -n +"$1" {{RUN_DIR}}/stream.jsonl
exit 0
