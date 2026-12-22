#!/bin/sh
# Ein eigener Ordner als Speicherort gehört anfangs root. Deshalb startet der Container als root,
# gibt /data dem Nutzer node und führt die App als dieser aus.
set -e
if [ "$(id -u)" = 0 ]; then
  find "$DATA_DIR" ! -user node -exec chown -h node:node {} + ||
    echo "Could not change the owner of $DATA_DIR. Make sure user $(id -u node) can write to it." >&2
  export HOME=/home/node
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
