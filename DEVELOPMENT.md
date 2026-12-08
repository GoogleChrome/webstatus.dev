# Development

## Table Of Contents

1. Requirements
2. Project Structure
3. Running Locally
4. Populate Data Locally
5. Populate Users Locally
6. Generating Code
7. Test Code
8. Building and Scanning Individual Container Images
9. Clean Up

## Requirements

The recommended way to do development is through the provided devcontainer. To
run a devcontainer, check out this
[web page](https://code.visualstudio.com/docs/devcontainers/containers#_system-requirements)
for the latest requirements to run devcontainer. The devcontainer will have
everything pre-installed.

## Project Structure

- backend/: Go backend code.
- frontend/: TypeScript frontend code.
- workflows/: Data pipelines for fetching and processing data.
- openapi/: OpenAPI specifications for APIs.
- jsonschema/: JSON schemas for data validation.
- antlr: Description of search grammar
- lib/gen: Output of generated code
- docs/ARCHITECTURE.md: Architecture diagrams

For a visual overview of how these components interact in the cloud and during local development, see the [Architecture Diagrams](./docs/ARCHITECTURE.md).

## Running locally

```sh
# Terminal 1
make start-local
```

This command will build the necessary Docker images, start Minikube
(a local Kubernetes cluster), and deploy the webstatus.dev services to it.

Once everything comes up, open a second terminal.

**Important**: By default, the services running in Minikube are not accessible
from your host machine. To enable access, in a new terminal, run:

```sh
# Terminal 2
make port-forward-manual
```

The output should match this:

```sh
$ make port-forward-manual
pkill kubectl -9 || true
kubectl wait --for=condition=ready pod/frontend
pod/frontend condition met
kubectl wait --for=condition=ready pod/backend
pod/backend condition met
kubectl port-forward --address 127.0.0.1 pod/frontend 5555:5555 2>&1 >/dev/null &
kubectl port-forward --address 127.0.0.1 pod/backend 8080:8080 2>&1 >/dev/null &
```

_Note_: Ignore the WARN statements that are printed in terminal 1 as a result of this
command. However, if the WARN statements appear later on and you did not run
this command or the `make port-forward-terminate` command, something may be wrong.

This will establish port forwarding, allowing you to access the backend at
http://localhost:8080 and the frontend at http://localhost:5555.

If you terminate everything in terminal 1, run this to clean up:

```sh
# Terminal 2
make port-forward-terminate
```

_Note_: Ignore the WARN statements that are printed in terminal 1 as a result of this
command. However, if the WARN statements appear later on and you did not run
this command or the `make port-forward-manual` command, something may be wrong.

### Locally Deployed Resources

The above skaffold command deploys multiple resources:

| Resource  | Description                    | Port Forwarded Address                                     | Internal Address                                                    |
| --------- | ------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------- |
| backend   | Backend service in ./backend   | http://localhost:8080                                      | http://backend:8080                                                 |
| frontend  | Frontend service in ./frontend | http://localhost:5555                                      | http://frontend:5555                                                |
| datastore | Datastore Emulator             | N/A                                                        | http://datastore:8086                                               |
| spanner   | Spanner Emulator               | N/A                                                        | spanner:9010 (grpc)<br />http://spanner:9020 (rest)                 |
| valkey    | Valkey                         | N/A                                                        | valkey:6379                                                         |
| auth      | Auth Emulator                  | http://localhost:9099<br />http://localhost:9100/auth (ui) | http://auth:9099<br />http://auth:9100/auth (ui)                    |
| wiremock  | Wiremock                       | http://localhost:8087                                      | http://api-github-mock.default.svc.cluster.local:8080 (GitHub Mock) |
| pubsub    | Pub/Sub Emulator               | N/A                                                        | http://pubsub:8060                                                  |
| gcs       | GCS Emulator                   | N/A                                                        | http://gcs:4443                                                     |

_In the event the servers are not responsive, make a temporary change to a file_
_in a watched directory (e.g. backend). This will rebuild and expose the_
_services._

## Populate Users Locally

After doing an initial deployment, we need to set up users in the auth emulator.

```sh
make dev_fake_users
```

The output of the command will indicate if it is successful.

## Populate Data Locally

After doing an initial deployment, the databases will be empty. Currently, you
can run a local version of the workflow to populate your database.

#### Option 1: Run local workflow to populate database

Run the following:

```sh
# Terminal 2 - Run local workflows
make dev_workflows
```

_Note: If the command fails, there might be a problem with the live data it is pulling_

#### Option 2: Run command to populate with fake data

An option could be to populate the database with fake data. This is useful if
the live data sources are down or constantly changing.

```sh
# Terminal 2 - Run local workflows
make dev_fake_data
```

#### Option 3: Load data from api.webstatus.dev

To test with real data from `api.webstatus.dev`, you can replace the `$API_URL` variable
in `apiUrl` settings property value in the `webstatus-app` component of
`frontend/src/static/index.html` with the URL "https://api.webstatus.dev" as follows:

```html
<webstatus-app
  settings='{"apiUrl": "https://api.webstatus.dev" ...}'
></webstatus-app>
```

#### Verify the database has data

Open `http://localhost:8080/v1/features` to see the features populated
from the latest snapshot from the web-features repo.

## OpenAPI

| Resource | Location                                                     |
| -------- | ------------------------------------------------------------ |
| backend  | [openapi/backend/openapi.yaml](openapi/backend/openapi.yaml) |

## Generating Code

### OpenAPI

#### Go and OpenAPI

There two common configurations used to generate code for Go.

- [openapi/server.cfg.yaml](openapi/server.cfg.yaml)
- [openapi/types.cfg.yaml](openapi/types.cfg.yaml)

This repository uses
[oapi-codegen/oapi-codegen](https://github.com/oapi-codegen/oapi-codegen) to generate the
types.

#### TypeScript and OpenAPI

The project use [openapi-typescript](https://github.com/drwpow/openapi-typescript)
to generate types.

#### Generate OpenAPI Code

If changes are made to the openapi definition, run:

```sh
make -B openapi
```

### JSON Schema

The project uses json schema to generate types from:

- [browser-compat-data](https://github.com/mdn/browser-compat-data/tree/main/schemas)
- [web-features](https://github.com/web-platform-dx/web-features/blob/main/schemas/defs.schema.json)
  - We make minor tweaks to the web-features schema to work with the
    [QuickType](https://github.com/glideapps/quicktype) tool to successfully generate the types

We vendor the files schemas locally in the [jsonschema](./jsonschema/) folder.

#### Generating JSON Schema Types

`make jsonschema`

### ANTLR

We use ANTLR v4 to describe the grammar for our search.

You can find the grammar in this [file](./antlr/FeatureSearch.g4)

In the same directory, is the [README](./antlr/FeatureSearch.md) for the grammar.

#### Go & ANTLR

Run `make antlr-gen`

#### TypeScript & ANTLR

TODO

## Test Code

To learn more about testing and linting the code, refer to the testing [document](./docs/testing.md).

## Building and Scanning Individual Container Images

To build a single production-like container image locally (without running Skaffold or Minikube) and inspect or smoke-test it:

```sh
# Tab-completable per-service targets (e.g. `make build-image-<TAB>`):
make build-image-backend
make build-image-workers/vcs_scanner
make build-image-frontend

# Or pass SERVICE= explicitly (see `make list-services`):
make build-image SERVICE=backend

# Run the built image locally
docker run --rm webstatus-local/backend:dev
```

To validate a reported container vulnerability before and after a fix using Google's `osv-scanner` (`ghcr.io/google/osv-scanner:v2` with `--pull=always` and live `api.osv.dev` lookups):

```sh
# 1. Scan an already-deployed image (RED check; configure Docker auth once for private GCP repos)
gcloud auth configure-docker us-central1-docker.pkg.dev
make scan-image IMAGE=us-central1-docker.pkg.dev/<project>/<repo>/backend@sha256:<digest>

# 2. Build and scan your local branch image (GREEN check; tab-completable via `make scan-service-<TAB>`)
make scan-service-backend
make scan-service-frontend
make scan-service-otel
```

Pass extra scanner flags with `OSV_SCANNER_ARGS` (for example, `make scan-service-backend OSV_SCANNER_ARGS="--format json"`).

If you invoke `./util/image_scan.sh` directly, you can also enable shell tab-completion for it with `eval "$(./util/image_scan.sh completion bash)"` (or `zsh`).

## Clean Up

To clean up the resources, do things in reverse:

- Stop Port Forwarding: `make port-forward-terminate`
- Stop Services (Local Setup): `make stop-local`
