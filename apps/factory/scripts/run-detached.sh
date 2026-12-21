#!/bin/sh
mkdir -p {{RUN_DIR}}
echo $$ > {{RUN_DIR}}/pid
"$@" > {{RUN_DIR}}/stream.jsonl 2> {{RUN_DIR}}/stderr.log
echo $? > {{RUN_DIR}}/exit.tmp
mv {{RUN_DIR}}/exit.tmp {{RUN_DIR}}/exit
