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
compose=(docker compose --project-name diffract-staging --env-file .env -f compose.yml -f compose.public.yml)

docker image load --quiet
docker image inspect "diffract-staging-backend:$release" "diffract-staging-proxy:$release" >/dev/null

probe=(curl -fsS --retry 5 --retry-all-errors --retry-delay 2 --max-time 5)
if "${compose[@]}" up -d --wait --wait-timeout 120 &&
    "${probe[@]}" http://127.0.0.1:8080/api/health &&
    [[ $("${probe[@]}" http://127.0.0.1:8080/api/messenger/mode) == false ]] &&
    [[ $("${probe[@]}" http://127.0.0.1:8080/revision.txt) == "$release" ]]; then
    printf '%s\n' "$release" > .release.new
    mv -f .release.new .release
    echo "Deployed $release"
else
    "${compose[@]}" logs --tail=80 backend proxy >&2 || true
    if [[ -n $previous && $release != "$previous" ]]; then
        STAGING_RELEASE=$previous "${compose[@]}" up -d --wait --wait-timeout 120
    fi
    exit 1
fi

for repository in diffract-staging-backend diffract-staging-proxy; do
    while IFS= read -r tag; do
        if [[ $tag =~ ^[0-9a-f]{40}$ && $tag != "$release" && $tag != "$previous" ]]; then
            docker image rm "$repository:$tag" >/dev/null || true
        fi
    done < <(docker image ls --format '{{.Tag}}' "$repository")
done
