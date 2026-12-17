#!/bin/bash
# The keychain of one release run (.github/workflows/release.yml), on a machine of GitHub's that is thrown away.
#
#   release-keychain.sh add      makes it, puts the certificate kept for downloads in it, and lets codesign use it
#   release-keychain.sh remove   deletes it
#
# The certificate comes in RELEASE_CERT_P12 (the .p12 file, base64) with its password in RELEASE_CERT_PASSWORD.
# Neither is printed, and the file is deleted as soon as it was read. The key is put in so that it can sign and
# cannot be copied out again. The keychain's own password is made here, for this run, and kept nowhere.
# The system's tools are called by their full path: a folder put in front of PATH must not stand in for them.
# docs/releasing.md says how the certificate is made.
set -euo pipefail

: "${RUNNER_TEMP:?run this in the release workflow, not by hand}"
keychain="$RUNNER_TEMP/release.keychain-db"

case "${1:-}" in
  add)
    : "${RELEASE_CERT_P12:?the secret RELEASE_CERT_P12 is not set in the environment release}"
    : "${RELEASE_CERT_PASSWORD:?the secret RELEASE_CERT_PASSWORD is not set in the environment release}"
    p12="$RUNNER_TEMP/release.p12"
    trap 'rm -f "$p12"' EXIT
    (umask 077 && printf '%s' "$RELEASE_CERT_P12" | /usr/bin/base64 --decode > "$p12")
    password="$(/usr/bin/openssl rand -hex 24)"
    /usr/bin/security create-keychain -p "$password" "$keychain"
    # No lock while the signing runs; it takes a few minutes.
    /usr/bin/security set-keychain-settings -lut 3600 "$keychain"
    /usr/bin/security unlock-keychain -p "$password" "$keychain"
    /usr/bin/security import "$p12" -k "$keychain" -P "$RELEASE_CERT_PASSWORD" -x -T /usr/bin/codesign > /dev/null
    # Without this codesign would ask, in a window nobody sees, whether it may use the key.
    /usr/bin/security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" > /dev/null
    # Searched first, with what was searched before: `security find-identity` and codesign look here.
    listed="$(/usr/bin/security list-keychains -d user)"
    others=()
    while IFS= read -r line; do
      line="${line#"${line%%[![:space:]]*}"}"
      line="${line#\"}"
      line="${line%\"}"
      if [ -n "$line" ]; then others+=("$line"); fi
    done <<< "$listed"
    # The form with + is for the bash of macOS, which takes an empty list for a name that is not set.
    /usr/bin/security list-keychains -d user -s "$keychain" ${others[@]+"${others[@]}"}
    ;;
  remove)
    if [ -e "$keychain" ]; then /usr/bin/security delete-keychain "$keychain"; fi
    ;;
  *)
    echo "usage: release-keychain.sh add|remove" >&2
    exit 2
    ;;
esac
