#!/bin/bash
set -euo pipefail

HTPASSWD_FILE="/etc/nginx/.htpasswd_dse"
PHP_BIN=$(command -v php8.3 || command -v php || echo "")

if [ $# -lt 1 ] || [ $# -gt 2 ]; then
    echo "Usage: $0 <username> [password]"
    echo "If password is omitted, a random 24-character password is generated."
    exit 1
fi

USERNAME="$1"
PASSWORD="${2:-}"

if [ -z "$PHP_BIN" ]; then
    echo "Error: PHP not found. Install php-cli first."
    exit 1
fi

if [[ ! "$USERNAME" =~ ^[A-Za-z0-9_.-]+$ ]]; then
    echo "Error: Username may contain only letters, numbers, dots, underscores, and hyphens."
    exit 1
fi

if [ -z "$PASSWORD" ]; then
    PASSWORD=$("$PHP_BIN" -r 'echo bin2hex(random_bytes(12));')
fi

# Check if user already exists
if sudo grep -q "^${USERNAME}:" "$HTPASSWD_FILE" 2>/dev/null; then
    echo "Removing existing user '${USERNAME}'..."
    TMP_FILE=$(mktemp)
    trap 'rm -f "$TMP_FILE"' EXIT
    TMP_MODE=$(sudo stat -f '%Lp' "$HTPASSWD_FILE" 2>/dev/null || sudo stat -c '%a' "$HTPASSWD_FILE")
    sudo awk -v username="$USERNAME" 'index($0, username ":") == 1 { next } { print }' \
        "$HTPASSWD_FILE" > "$TMP_FILE"
    sudo install -m "$TMP_MODE" "$TMP_FILE" "$HTPASSWD_FILE"
fi

# Generate bcrypt hash using PHP
HASH=$("$PHP_BIN" -r 'echo password_hash($argv[1], PASSWORD_BCRYPT);' "$PASSWORD")

# Append to htpasswd file
echo "${USERNAME}:${HASH}" | sudo tee -a "$HTPASSWD_FILE" > /dev/null

echo "User '${USERNAME}' added successfully to $HTPASSWD_FILE"
echo
echo "username: ${USERNAME}"
echo "password: ${PASSWORD}"
