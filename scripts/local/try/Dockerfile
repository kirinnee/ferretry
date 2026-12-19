# fy-try-base: the one local image every test instance and every PR build runs in. Nothing secret goes in: no login, no
# token, no credential file. Real /etc/passwd and /etc/group entries for kirin (uid/gid 1000) matter because a stock
# nixos/nix image symlinks both files and `docker exec` then fails on this box.
FROM debian:trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --gid 1000 kirin \
 && useradd --uid 1000 --gid 1000 --create-home --home-dir /home/kirin --shell /bin/bash kirin \
 && mkdir -p /cache /src /fy && chown 1000:1000 /cache /src /fy
USER 1000:1000
WORKDIR /home/kirin
