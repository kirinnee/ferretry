#!/usr/bin/env bash
bash kenda-real.sh 2>&1 | cut -c1-900
echo PATCH; echo ENDPATCH
