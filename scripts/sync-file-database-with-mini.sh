#!/usr/bin/env bash
# Sync pdf-reader files and MongoDB from mini into this local checkout.
#
# Steps:
#   0. Run scripts/rsync-data-with-mini.sh
#      (pdf-reader/data and video-tutor/subjects from mini -> local)
#   1. On mini: mongodump DB_NAME -> ./backup/local/db-<timestamp>/,
#      zip it -> ./backup/mini/db-<timestamp>.zip, and SFTP it to local ./backup/mini/
#   2. On local machine: mongodump DB_NAME -> ./backup/local/db-<timestamp>/,
#      and zip it -> ./backup/local/db-<timestamp>.zip
#   3. On local machine: unzip downloaded ./backup/mini/db-<timestamp>.zip
#      and mongorestore --drop the unzipped dump into local DB_NAME
#
# Run from anywhere. Paths are relative to the project root.
# Overridable env vars:
#   DB_NAME             (default: pdf-reader)
#   TARGET_SSH          (default: mini)
#   REMOTE_APP_DIR      (default: /var/www/html/pdf-reader)
#   LOCAL_MONGODB_URI   (default: read from local .env)
#   REMOTE_MONGODB_URI  (default: read on mini from .env)
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:${PATH}"

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RSYNC_SCRIPT="${APP_DIR}/scripts/rsync-data-with-mini.sh"

DB_NAME="${DB_NAME:-pdf-reader}"
TARGET_MACHINE="${TARGET_MACHINE:-mini}"
TARGET_SSH="${TARGET_SSH:-mini}"
REMOTE_APP_DIR="${REMOTE_APP_DIR:-/var/www/html/pdf-reader}"

LOCAL_ENV_FILE="${LOCAL_ENV_FILE:-${APP_DIR}/.env}"
REMOTE_ENV_FILE="${REMOTE_ENV_FILE:-${REMOTE_APP_DIR}/.env}"

read_env_var() {
  local file="$1"
  local key="$2"
  if [[ ! -f "$file" ]]; then
    return 1
  fi
  local line
  line="$(grep -E "^${key}=" "$file" | head -n 1 || true)"
  if [[ -z "$line" ]]; then
    return 1
  fi
  local val="${line#*=}"
  val="$(printf '%s' "$val" | tr -d '\r')"
  val="${val#\"}"
  val="${val%\"}"
  val="${val#\'}"
  val="${val%\'}"
  printf '%s' "$val"
}

if [[ ! -f "$RSYNC_SCRIPT" ]]; then
  echo "ERROR: Required rsync script not found: $RSYNC_SCRIPT" >&2
  exit 1
fi

for cmd in rsync ssh sftp mongodump mongorestore zip unzip; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "ERROR: Required command not found: $cmd" >&2
    exit 1
  fi
done

LOCAL_MONGODB_URI="${LOCAL_MONGODB_URI:-$(read_env_var "$LOCAL_ENV_FILE" MONGODB_URI || true)}"
if [[ -z "$LOCAL_MONGODB_URI" ]]; then
  echo "ERROR: Could not determine LOCAL_MONGODB_URI from $LOCAL_ENV_FILE" >&2
  echo "       Create ${LOCAL_ENV_FILE} with MONGODB_URI, or set LOCAL_MONGODB_URI." >&2
  exit 1
fi
REMOTE_MONGODB_URI="${REMOTE_MONGODB_URI:-}"

cd "$APP_DIR"
mkdir -p "./backup/${TARGET_MACHINE}" ./backup/local

SSH_CONTROL_PATH="$(mktemp -u "${TMPDIR:-/tmp}/sync-${TARGET_MACHINE}-ssh-XXXXXX")"
SSH_OPTS=(-o ControlMaster=auto -o "ControlPath=${SSH_CONTROL_PATH}" -o ControlPersist=60)
cleanup_ssh() {
  ssh -O exit -o "ControlPath=${SSH_CONTROL_PATH}" "$TARGET_SSH" >/dev/null 2>&1 || true
  rm -f "$SSH_CONTROL_PATH"
}
trap cleanup_ssh EXIT

echo "==> Checking local MongoDB connection for ${DB_NAME}..."
mongodump --uri="$LOCAL_MONGODB_URI" --db="$DB_NAME" --archive=/dev/null >/dev/null

echo "==> [0/3] Syncing files from ${TARGET_MACHINE} with ${RSYNC_SCRIPT}..."
bash "$RSYNC_SCRIPT"

# 1. Export DB on mini -> ./backup/local/db-<timestamp>/,
#    zip -> ./backup/mini/db-<timestamp>.zip, and SFTP back to local ./backup/mini/
TARGET_TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
TARGET_BACKUP_STEM="db-${TARGET_TIMESTAMP}"
TARGET_ZIP_NAME="${TARGET_BACKUP_STEM}.zip"
REMOTE_ZIP_PATH="${REMOTE_APP_DIR}/backup/${TARGET_MACHINE}/${TARGET_ZIP_NAME}"
LOCAL_TARGET_ZIP_PATH="./backup/${TARGET_MACHINE}/${TARGET_ZIP_NAME}"

echo "==> [1/3] Exporting ${DB_NAME} on ${TARGET_MACHINE} (${TARGET_SSH}) and zipping to ./backup/${TARGET_MACHINE}/${TARGET_ZIP_NAME}..."
REMOTE_ARGS="$(printf ' %q' \
  "$REMOTE_APP_DIR" \
  "$DB_NAME" \
  "$TARGET_MACHINE" \
  "$TARGET_BACKUP_STEM" \
  "$TARGET_ZIP_NAME" \
  "$REMOTE_ENV_FILE" \
  "$REMOTE_MONGODB_URI")"
ssh "${SSH_OPTS[@]}" "$TARGET_SSH" "bash -s --${REMOTE_ARGS}" <<'EOF'
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:${PATH}"

REMOTE_APP_DIR="$1"
DB_NAME="$2"
TARGET_MACHINE="$3"
BACKUP_STEM="$4"
ZIP_NAME="$5"
REMOTE_ENV_FILE="$6"
REMOTE_URI="${7:-}"

read_remote_env_var() {
  local file="$1"
  local key="$2"
  if [[ ! -f "$file" ]]; then
    return 1
  fi
  local line
  line="$(grep -E "^${key}=" "$file" | head -n 1 || true)"
  if [[ -z "$line" ]]; then
    return 1
  fi
  local val="${line#*=}"
  val="$(printf '%s' "$val" | tr -d '\r')"
  val="${val#\"}"
  val="${val%\"}"
  val="${val#\'}"
  val="${val%\'}"
  printf '%s' "$val"
}

for cmd in mongodump zip; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "ERROR: Required command not found on ${TARGET_MACHINE}: $cmd" >&2
    exit 1
  fi
done

if [[ -z "$REMOTE_URI" ]]; then
  REMOTE_URI="$(read_remote_env_var "$REMOTE_ENV_FILE" MONGODB_URI || true)"
fi
if [[ -z "$REMOTE_URI" ]]; then
  echo "ERROR: Could not determine MONGODB_URI on ${TARGET_MACHINE} from ${REMOTE_ENV_FILE}" >&2
  exit 1
fi

cd "$REMOTE_APP_DIR"
mkdir -p "./backup/local/${BACKUP_STEM}" "./backup/${TARGET_MACHINE}"

mongodump --uri="$REMOTE_URI" --db="$DB_NAME" --out="./backup/local/${BACKUP_STEM}"
(cd "./backup/local" && zip -r "${REMOTE_APP_DIR}/backup/${TARGET_MACHINE}/${ZIP_NAME}" "${BACKUP_STEM}")
EOF

echo "==> [1/3] Downloading ${REMOTE_ZIP_PATH} via SFTP to ${LOCAL_TARGET_ZIP_PATH}..."
sftp "${SSH_OPTS[@]}" "${TARGET_SSH}:${REMOTE_ZIP_PATH}" "${LOCAL_TARGET_ZIP_PATH}"

# 2. Export local DB -> ./backup/local/db-<timestamp>/ and zip -> ./backup/local/db-<timestamp>.zip
LOCAL_TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
LOCAL_BACKUP_STEM="db-${LOCAL_TIMESTAMP}"
LOCAL_DUMP_DIR="./backup/local/${LOCAL_BACKUP_STEM}"
LOCAL_ZIP_NAME="${LOCAL_BACKUP_STEM}.zip"

echo "==> [2/3] Backing up local ${DB_NAME} to ${LOCAL_DUMP_DIR}/ and ./backup/local/${LOCAL_ZIP_NAME}..."
mkdir -p "$LOCAL_DUMP_DIR"
mongodump --uri="$LOCAL_MONGODB_URI" --db="$DB_NAME" --out="$LOCAL_DUMP_DIR"
(cd "./backup/local" && zip -r "$LOCAL_ZIP_NAME" "$LOCAL_BACKUP_STEM")

# 3. Unzip downloaded mini backup and import unzipped folder into local DB
echo "==> [3/3] Unzipping ${LOCAL_TARGET_ZIP_PATH}..."
unzip -o "$LOCAL_TARGET_ZIP_PATH" -d "./backup/${TARGET_MACHINE}"

RESTORE_DB_DIR="./backup/${TARGET_MACHINE}/${TARGET_BACKUP_STEM}/${DB_NAME}"
if [[ ! -d "$RESTORE_DB_DIR" ]]; then
  echo "ERROR: Expected unzipped database folder not found: $RESTORE_DB_DIR" >&2
  exit 1
fi

echo "==> [3/3] Importing ${RESTORE_DB_DIR} into local database ${DB_NAME}..."
mongorestore --drop --uri="$LOCAL_MONGODB_URI" --db="$DB_NAME" "$RESTORE_DB_DIR"

echo "==> Done! Synced files and ${DB_NAME} from ${TARGET_MACHINE} to local."
echo "    Mini DB zip:  ${LOCAL_TARGET_ZIP_PATH}"
echo "    Local DB zip: ./backup/local/${LOCAL_ZIP_NAME}"
