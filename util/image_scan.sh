#!/usr/bin/env bash
# Copyright 2026 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

# Local helper to build individual service images and verify container
# vulnerabilities (Red -> Green) using Google's OSV-Scanner v2.
#
# Usage:
#   ./util/image_scan.sh build <service>
#   ./util/image_scan.sh scan-service <service> [osv-scanner flags...]
#   ./util/image_scan.sh scan-image <image-ref> [osv-scanner flags...]
#   ./util/image_scan.sh list-services
#   ./util/image_scan.sh completion <bash|zsh>
#
# Examples:
#   ./util/image_scan.sh build backend
#   ./util/image_scan.sh scan-service backend
#   ./util/image_scan.sh scan-service workers/vcs_scanner
#   ./util/image_scan.sh scan-service frontend
#   ./util/image_scan.sh scan-service otel
#   ./util/image_scan.sh scan-image us-central1-docker.pkg.dev/.../backend@sha256:...

set -euo pipefail

OSV_SCANNER_IMAGE="${OSV_SCANNER_IMAGE:-ghcr.io/google/osv-scanner:v2}"
PLATFORM="${IMAGE_PLATFORM:-linux/amd64}"
BUILT_IMAGE=""
TEMP_DIR=""

cleanup() {
  if [[ -n "${TEMP_DIR}" && -d "${TEMP_DIR}" ]]; then
    rm -rf "${TEMP_DIR}"
  fi
}
trap cleanup EXIT

usage() {
  cat >&2 <<'EOF'
Usage:
  util/image_scan.sh build <service>
  util/image_scan.sh scan-service <service> [osv-scanner args...]
  util/image_scan.sh scan-image <image-ref> [osv-scanner args...]
  util/image_scan.sh list-services
  util/image_scan.sh completion <bash|zsh>

Services:
  backend, frontend, otel, or any Go module path with cmd/server or cmd/job
  (e.g. workers/vcs_scanner, workflows/steps/services/bcd_consumer).
EOF
}

list_services() {
  local services=("frontend" "otel")
  local dir
  for dir in */cmd/server workers/*/cmd/job workflows/steps/services/*/cmd/job; do
    if [[ -d "${dir}" ]]; then
      services+=("${dir%/cmd/*}")
    fi
  done
  printf '%s\n' "${services[@]}" | sort -u
}

print_completion() {
  local shell_name="$1"
  case "${shell_name}" in
    bash)
      cat <<'EOF'
_webstatus_image_scan_completions() {
  local cur prev cmd
  cur="${COMP_WORDS[COMP_CWORD]}"
  prev="${COMP_WORDS[COMP_CWORD-1]}"
  cmd="${COMP_WORDS[0]}"
  if [[ ${COMP_CWORD} -eq 1 ]]; then
    mapfile -t COMPREPLY < <(compgen -W "build scan-service scan-image list-services completion" -- "${cur}")
    return 0
  fi
  case "${prev}" in
    build|scan-service)
      mapfile -t COMPREPLY < <(compgen -W "$("${cmd}" list-services 2>/dev/null)" -- "${cur}")
      ;;
    completion)
      mapfile -t COMPREPLY < <(compgen -W "bash zsh" -- "${cur}")
      ;;
  esac
}
complete -F _webstatus_image_scan_completions ./util/image_scan.sh util/image_scan.sh image_scan.sh
EOF
      ;;
    zsh)
      cat <<'EOF'
#compdef image_scan.sh ./util/image_scan.sh util/image_scan.sh
_webstatus_image_scan_completions() {
  local -a actions services
  actions=(build scan-service scan-image list-services completion)
  if (( CURRENT == 2 )); then
    _describe 'action' actions
    return
  fi
  case "${words[2]}" in
    build|scan-service)
      services=(${(f)"$("${words[1]}" list-services 2>/dev/null)"})
      _describe 'service' services
      ;;
    completion)
      compadd bash zsh
      ;;
  esac
}
compdef _webstatus_image_scan_completions ./util/image_scan.sh util/image_scan.sh image_scan.sh
EOF
      ;;
    *)
      echo "Error: unsupported shell '${shell_name}'. Expected 'bash' or 'zsh'." >&2
      exit 1
      ;;
  esac
}

extract_otel_image() {
  local img
  img="$(sed -nE 's/^[[:space:]]*otel_collector_image[[:space:]]*=[[:space:]]*"([^"]+)"/\1/p' infra/telemetry.tf | head -n 1)"
  if [[ -z "${img}" ]]; then
    echo "Error: could not extract otel_collector_image from infra/telemetry.tf" >&2
    exit 1
  fi
  printf '%s\n' "${img}"
}

build_service() {
  local raw_service="$1"
  local service
  service="${raw_service#./}"
  service="${service%/}"

  if [[ "${service}" == "otel" ]]; then
    BUILT_IMAGE="$(extract_otel_image)"
    echo ">>> Pulling OTel collector image from infra/telemetry.tf: ${BUILT_IMAGE}" >&2
    docker pull --platform "${PLATFORM}" "${BUILT_IMAGE}"
    return 0
  fi

  local slug tag
  slug="$(printf '%s' "${service}" | tr '/[:upper:]' '-[:lower:]')"
  tag="webstatus-local/${slug}:dev"

  if [[ "${service}" == "frontend" ]]; then
    echo ">>> Building frontend image (${tag})..." >&2
    docker build \
      --platform "${PLATFORM}" \
      --target static \
      --build-arg service_dir=frontend \
      -f images/nodejs_service.Dockerfile \
      -t "${tag}" \
      .
    BUILT_IMAGE="${tag}"
    return 0
  fi

  if [[ ! -f "${service}/go.mod" ]]; then
    echo "Error: '${service}' is not 'frontend', 'otel', or a Go module directory containing go.mod." >&2
    exit 1
  fi

  local main_binary="${MAIN_BINARY:-}"
  if [[ -z "${main_binary}" ]]; then
    if [[ -d "${service}/cmd/server" ]]; then
      main_binary="server"
    elif [[ -d "${service}/cmd/job" ]]; then
      main_binary="job"
    else
      echo "Error: could not find cmd/server or cmd/job under '${service}'. Set MAIN_BINARY explicitly." >&2
      exit 1
    fi
  fi

  echo ">>> Building Go image for ${service} (MAIN_BINARY=${main_binary}) as ${tag}..." >&2
  docker build \
    --platform "${PLATFORM}" \
    --build-arg service_dir="${service}" \
    --build-arg MAIN_BINARY="${main_binary}" \
    -f images/go_service.Dockerfile \
    -t "${tag}" \
    .
  BUILT_IMAGE="${tag}"
}

pull_if_missing() {
  local image="$1"
  if docker image inspect "${image}" >/dev/null 2>&1; then
    return 0
  fi

  echo ">>> Image not found locally; pulling ${image}..." >&2
  if ! docker pull --platform "${PLATFORM}" "${image}"; then
    local registry_host
    registry_host="${image%%/*}"
    if [[ "${registry_host}" == *"-docker.pkg.dev" || "${registry_host}" == "gcr.io" || "${registry_host}" == *".gcr.io" ]]; then
      cat >&2 <<EOF

Error: failed to pull '${image}'.
If this is a private GCP Artifact Registry / GCR image, configure Docker auth first:
  gcloud auth configure-docker ${registry_host}
EOF
    fi
    exit 1
  fi
}

scan_image() {
  local image="$1"
  shift

  pull_if_missing "${image}"

  TEMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/webstatus-osv-scan.XXXXXX")"
  chmod 0700 "${TEMP_DIR}"
  local tarball="${TEMP_DIR}/image.tar"

  echo ">>> Exporting ${image} to temporary archive..." >&2
  docker save -o "${tarball}" "${image}"
  # Make the tarball readable by non-root users inside the scanner container
  # while keeping the host temp directory mode 0700.
  chmod 0644 "${tarball}"

  echo ">>> Scanning ${image} with ${OSV_SCANNER_IMAGE}..." >&2
  local rc=0
  docker run --rm --pull=always \
    -v "${tarball}:/image.tar:ro" \
    "${OSV_SCANNER_IMAGE}" \
    scan image --archive /image.tar "$@" || rc=$?

  if [[ "${rc}" -eq 0 ]]; then
    echo ">>> OSV-Scanner: no vulnerabilities found in ${image}." >&2
  elif [[ "${rc}" -eq 1 ]]; then
    echo ">>> OSV-Scanner: vulnerabilities found in ${image} (see report above)." >&2
  fi
  return "${rc}"
}

if [[ $# -lt 1 ]]; then
  usage
  exit 1
fi

ACTION="$1"
shift

case "${ACTION}" in
  list-services)
    list_services
    ;;
  completion)
    if [[ $# -lt 1 ]]; then
      usage
      exit 1
    fi
    print_completion "$1"
    ;;
  build)
    if [[ $# -lt 1 ]]; then
      usage
      exit 1
    fi
    build_service "$1"
    echo ">>> Ready: ${BUILT_IMAGE}"
    echo "    Try it:  docker run --rm ${BUILT_IMAGE}"
    echo "    Scan it: make scan-image IMAGE=${BUILT_IMAGE}"
    ;;
  scan-service)
    if [[ $# -lt 1 ]]; then
      usage
      exit 1
    fi
    TARGET="$1"
    shift
    build_service "${TARGET}"
    scan_image "${BUILT_IMAGE}" "$@"
    ;;
  scan-image)
    if [[ $# -lt 1 ]]; then
      usage
      exit 1
    fi
    TARGET="$1"
    shift
    scan_image "${TARGET}" "$@"
    ;;
  *)
    echo "Error: unknown action '${ACTION}'." >&2
    usage
    exit 1
    ;;
esac
