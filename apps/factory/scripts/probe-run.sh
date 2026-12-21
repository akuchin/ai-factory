#!/bin/sh
[ -e {{RUN_DIR}}/stream.jsonl ] && echo started
[ -e {{RUN_DIR}}/exit ] && echo exited
exit 0
