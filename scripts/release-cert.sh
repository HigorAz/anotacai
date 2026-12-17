#!/bin/bash
# Makes the certificate kept for downloads. The owner runs it once, on a Mac; docs/releasing.md says when.
#
# It is a self-signed code signing certificate. macOS does not trust it and never will: what it gives is that
# every download is signed by the same certificate, so the permissions a person grants hold from one version to
# the next. Lose the key and the next version makes macOS ask everyone again, so keep a copy of the folder.
#
# Nothing leaves this computer here. The folder it writes can be read by you only:
#   key.pem, cert.pem   the key and the certificate. The key is not locked: whoever reads it can sign as you
#   cert.p12            both in one file, locked with the password in password.txt
#   cert.p12.base64     that file as text, which is what the secret RELEASE_CERT_P12 holds
set -euo pipefail

name="Anotacai Release Signing"
dir="${ANOTACAI_RELEASE_CERT_DIR:-$HOME/.config/anotacai/release-cert}"

if [ -e "$dir" ]; then
  echo "$dir is there already. A second certificate would make macOS ask everyone for their permissions again: nothing was made." >&2
  exit 1
fi

umask 077
mkdir -p "$dir"
cd "$dir"
# By its full path from here on, so what is removed after a failure is this folder wherever the run began.
dir="$(pwd -P)"
# Half a certificate is none: if a step fails, the folder goes, so the next run starts clean.
trap 'cd / && rm -rf "$dir" && echo "It failed, and $dir was removed: nothing was made." >&2' ERR

# The system's own openssl: the keychain reads the .p12 it writes.
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 3650 \
  -subj "/CN=$name" \
  -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=critical,codeSigning" \
  -addext "basicConstraints=critical,CA:FALSE" 2> /dev/null
/usr/bin/openssl rand -hex 24 | tr -d '\n' > password.txt
/usr/bin/openssl pkcs12 -export -inkey key.pem -in cert.pem -name "$name" -out cert.p12 -passout file:password.txt
base64 -i cert.p12 | tr -d '\n' > cert.p12.base64

echo "Made \"$name\" in $dir, good for ten years."
echo "Next, in the checkout, give it to the release workflow (neither command prints a value):"
echo "  gh secret set RELEASE_CERT_P12 --env release < \"$dir/cert.p12.base64\""
echo "  gh secret set RELEASE_CERT_PASSWORD --env release < \"$dir/password.txt\""
echo "Then keep a copy of $dir somewhere safe."
