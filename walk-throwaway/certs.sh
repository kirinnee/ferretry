#!/bin/bash
# certs.sh <dir>: a made-up authority and a certificate for the made-up model, valid for this run only
set -euo pipefail; cd "$1"
openssl req -x509 -newkey rsa:2048 -nodes -days 3 -keyout ca.key -out ca.pem -subj '/CN=made-up walk authority' -addext 'basicConstraints=critical,CA:TRUE' 2>/dev/null
openssl req -newkey rsa:2048 -nodes -keyout srv.key -out srv.csr -subj '/CN=api.deepseek.com' 2>/dev/null
printf 'subjectAltName=DNS:api.deepseek.com,DNS:api.anthropic.com,DNS:api.openai.com' > srv.ext
openssl x509 -req -in srv.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 3 -extfile srv.ext -out srv.pem 2>/dev/null; rm -f ca.key srv.csr; ls
