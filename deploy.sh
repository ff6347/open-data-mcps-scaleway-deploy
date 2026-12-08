#!/usr/bin/env bash
# ABOUTME: Creates or updates one Scaleway container and resolves its namespace.
# ABOUTME: Refuses failed or ambiguous lookups before creating cloud resources.
set -euo pipefail

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

command=${1:-check}
[[ $# -le 1 ]] || fail "Usage: $0 [check|create|deploy]"
case "$command" in
  check|create|deploy) ;;
  *) fail "Usage: $0 [check|create|deploy]" ;;
esac

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=deploy.conf
source "$root/deploy.conf"

for field in ORGANIZATION_ID PROJECT_ID REGION CONTAINER_NAME IMAGE PRIVACY HEALTH_PATH; do
  [[ -n ${!field:-} ]] || fail "Set $field in deploy.conf"
done
: "${NAMESPACE_ID:=}" "${NAMESPACE_NAME:=}"
[[ -n $NAMESPACE_ID || -n $NAMESPACE_NAME ]] || fail "Set NAMESPACE_ID or NAMESPACE_NAME"
uuid='^[[:xdigit:]]{8}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{12}$'
[[ $ORGANIZATION_ID =~ $uuid ]] || fail "ORGANIZATION_ID must be a UUID"
[[ $PROJECT_ID =~ $uuid ]] || fail "PROJECT_ID must be a UUID"
[[ -z $NAMESPACE_ID || $NAMESPACE_ID =~ $uuid ]] || fail "NAMESPACE_ID must be a UUID"
[[ $REGION =~ ^(fr-par|nl-ams|pl-waw|it-mil)$ ]] || fail "REGION is not supported by this CLI"
[[ $PRIVACY == public || $PRIVACY == private ]] || fail "PRIVACY must be public or private"
[[ $HEALTH_PATH == /* ]] || fail "HEALTH_PATH must start with /"

for field in MVCPU_LIMIT MEMORY_LIMIT_BYTES PORT MIN_SCALE MAX_SCALE CONCURRENT_REQUESTS TIMEOUT_SECONDS; do
  value=${!field:-}
  [[ $value =~ ^(0|[1-9][0-9]{0,15})$ ]] || fail "$field must be a nonnegative integer"
  [[ $field == MIN_SCALE || $value -gt 0 ]] || fail "$field must be positive"
done
[[ $MIN_SCALE -le $MAX_SCALE ]] || fail "MIN_SCALE must not exceed MAX_SCALE"
[[ $PORT -le 65535 ]] || fail "PORT must not exceed 65535"

if [[ $command == check ]]; then
  printf 'Configuration valid.\n'
  exit 0
fi

export SCW_DEFAULT_ORGANIZATION_ID="$ORGANIZATION_ID"
export SCW_DEFAULT_PROJECT_ID="$PROJECT_ID"

find_id() {
  local kind=$1 field=$2 scope=$3 name=$4 resources
  resources=$(scw container "$kind" list "${field//_/-}=$scope" "name=$name" "region=$REGION" -o json) || return
  jq -r --arg field "$field" --arg scope "$scope" --arg name "$name" '
    if type != "array" then error("Expected a resource list")
    elif any(.[]; type != "object" or .[$field] != $scope
      or (.name | type != "string")
      or (.id | type != "string" or length == 0))
    then error("Resource list contains invalid or out-of-scope entries")
    else map(select(.name == $name)) |
      if length > 1 then error("Ambiguous exact-name matches")
      elif length == 1 then .[0].id
      else "" end
    end
  ' <<< "$resources"
}

namespace_id=$NAMESPACE_ID
if [[ -n $namespace_id ]]; then
  namespace=$(scw container namespace get "$namespace_id" "region=$REGION" -o json)
else
  namespace_id=$(find_id namespace project_id "$PROJECT_ID" "$NAMESPACE_NAME")
  if [[ -z $namespace_id ]]; then
    namespace=$(scw container namespace create "project-id=$PROJECT_ID" "name=$NAMESPACE_NAME" "region=$REGION" --wait -o json)
    namespace_id=$(jq -er '.id | select(type == "string" and length > 0)' <<< "$namespace")
  else
    namespace=$(scw container namespace get "$namespace_id" "region=$REGION" -o json)
  fi
fi
jq -e --arg project "$PROJECT_ID" --arg id "$namespace_id" '
  .project_id == $project and .id == $id
' <<< "$namespace" > /dev/null || fail "Namespace does not match the configured project and ID"

container_id=$(find_id container namespace_id "$namespace_id" "$CONTAINER_NAME")
memory_limit_gb=$(jq -n --argjson bytes "$MEMORY_LIMIT_BYTES" '$bytes / 1000000000')
settings=(
  "image=$IMAGE"
  "privacy=$PRIVACY"
  "mvcpu-limit=$MVCPU_LIMIT"
  "memory-limit-bytes=${memory_limit_gb}GB"
  "port=$PORT"
  "min-scale=$MIN_SCALE"
  "max-scale=$MAX_SCALE"
  "scaling-option.concurrent-requests-threshold=$CONCURRENT_REQUESTS"
  "timeout=${TIMEOUT_SECONDS}s"
  "liveness-probe.http.path=$HEALTH_PATH"
)
if [[ -z $container_id ]]; then
  container=$(scw container container create "namespace-id=$namespace_id" "name=$CONTAINER_NAME" "${settings[@]}" "region=$REGION" --wait -o json)
  container_id=$(jq -er '.id | select(type == "string" and length > 0)' <<< "$container")
elif [[ $command == deploy ]]; then
  scw container container update "$container_id" "${settings[@]}" "region=$REGION" --wait -o json > /dev/null
else
  printf 'Container already exists; create leaves it unchanged.\n'
fi
printf 'Namespace: %s\nContainer: %s\n' "$namespace_id" "$container_id"
