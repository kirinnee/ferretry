#!/bin/bash
export PATH=/nix/store/x98gls54ki3fmm2pv2cmi6z8mcda6glk-nodejs-24.18.0/bin:$PATH
export FY_RELAY_DIRECTORY_ORIGIN=off FY_BROWSER_LOOPBACK_ONLY=1
export FY_AREA7_SHOTS_DIR=/home/kirin/runs/$1
exec bun test --config=bunfig.realworld.toml --timeout 120000 packages/app/tests/realworld/$2
