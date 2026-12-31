#!/usr/bin/env bash
set -euo pipefail

cd /srv/diffract-staging
exec 9>.deploy.lock
flock -w 180 9

previous=$(cat .release 2>/dev/null || true)
if [[ ${SSH_ORIGINAL_COMMAND:-} == revision ]]; then
    printf '%s\n' "${previous:-none}"
    exit
fi

if [[ ! ${SSH_ORIGINAL_COMMAND:-} =~ ^deploy\ ([0-9a-f]{40})\ ([0-9a-f]{40}|none)$ ]]; then
    echo "Expected: revision or deploy <commit SHA> <previous SHA or none>" >&2
    exit 2
fi

release=${BASH_REMATCH[1]}
if [[ ${previous:-none} != "${BASH_REMATCH[2]}" ]]; then
    echo "The deployed revision changed. Retry with the current revision." >&2
    exit 1
fi

export STAGING_RELEASE=$release
local_stack=(docker compose --project-name diffract-staging --env-file .env -f compose.yml)
public_stack=("${local_stack[@]}" -f compose.public.yml)
postgres=("${local_stack[@]}" exec -T postgres)
start=(up -d --wait --wait-timeout 120)
probe=(curl -fsS --retry 5 --retry-all-errors --retry-delay 2 --max-time 5)

check_release() {
    local origin
    origin="http://$("${local_stack[@]}" port proxy 8080)"
    "${probe[@]}" "$origin/api/health"
    [[ $("${probe[@]}" "$origin/api/messenger/mode") == false ]]
    [[ $("${probe[@]}" "$origin/revision.txt") == "$STAGING_RELEASE" ]]
}

snapshot=
rollback() {
    local status=$?
    trap - EXIT
    "${local_stack[@]}" logs --tail=80 backend proxy >&2 || true
    "${local_stack[@]}" stop proxy backend
    if [[ -n $snapshot ]]; then
        # The old binary rejects migrations absent from its embedded list.
        # Swap names atomically and retain the failed database for diagnosis.
        local failed="diffract_failed_${release:0:12}_$(date +%s)"
        "${postgres[@]}" psql -X -U diffract -d postgres -v ON_ERROR_STOP=1 -1 \
            -c "ALTER DATABASE diffract RENAME TO $failed" \
            -c "ALTER DATABASE $snapshot RENAME TO diffract"
        echo "Restored database. Failed database retained as $failed." >&2
    fi
    if [[ -n $previous ]]; then
        export STAGING_RELEASE=$previous
        "${public_stack[@]}" "${start[@]}"
        check_release
        echo "Restored $previous" >&2
    fi
    exit "$status"
}

docker image load --quiet
docker image inspect "diffract-staging-backend:$release" "diffract-staging-proxy:$release" >/dev/null
if [[ -n $previous ]]; then
    [[ $previous =~ ^[0-9a-f]{40}$ ]]
    docker image inspect "diffract-staging-backend:$previous" "diffract-staging-proxy:$previous" >/dev/null
fi

# No client writes between the snapshot and the candidate's local checks.
"${local_stack[@]}" "${start[@]}" postgres redis object-store
trap rollback EXIT
"${public_stack[@]}" stop proxy backend
if [[ -n $previous && $release != "$previous" ]]; then
    "${postgres[@]}" createdb -U diffract --template=diffract "diffract_rollback_$previous"
    snapshot="diffract_rollback_$previous"
fi

"${local_stack[@]}" "${start[@]}"
check_release
"${public_stack[@]}" "${start[@]}" --no-deps proxy
check_release
printf '%s\n' "$release" > .release.new
mv -f .release.new .release
trap - EXIT
echo "Deployed $release"
if [[ -n $snapshot ]]; then
    "${postgres[@]}" dropdb -U diffract "$snapshot" || echo "Cleanup required for $snapshot" >&2
fi

for repository in diffract-staging-backend diffract-staging-proxy; do
    while IFS= read -r tag; do
        if [[ $tag =~ ^[0-9a-f]{40}$ && $tag != "$release" && $tag != "$previous" ]]; then
            docker image rm "$repository:$tag" >/dev/null || true
        fi
    done < <(docker image ls --format '{{.Tag}}' "$repository")
done
