#!/usr/bin/env bash
set -euo pipefail

mkdir -p .keys

if [ ! -f .keys/access_private.pem ]; then
  openssl genpkey -algorithm RSA -out .keys/access_private.pem -pkeyopt rsa_keygen_bits:2048
fi

if [ ! -f .keys/access_public.pem ]; then
  openssl rsa -in .keys/access_private.pem -pubout -out .keys/access_public.pem
fi

chmod 600 .keys/access_private.pem
chmod 644 .keys/access_public.pem

echo "JWT keys generated in .keys/"
