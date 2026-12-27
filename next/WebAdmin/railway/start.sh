#!/bin/sh
set -eu
umask 077
if [ "${RAILWAY_VOLUME_MOUNT_PATH:-}" != /data ] || [ "${NEXUS_WEB_DATA:-}" != /data ] ||
   ! mountpoint -q /data || [ -L /data ]; then
    echo "Nexus requires a mounted Railway volume at /data" >&2
    exit 1
fi
if [ "$(id -u)" = 0 ]; then
    chown 1654:1654 /data
    chmod 700 /data
    exec setpriv --reuid=1654 --regid=1654 --clear-groups --no-new-privs dotnet /app/Nexus.WebAdmin.dll
fi
exec dotnet /app/Nexus.WebAdmin.dll
