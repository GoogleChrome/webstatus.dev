# Copyright 2023 Google LLC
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

FROM node:26.5.0-alpine3.23 AS builder

WORKDIR /work
ARG service_dir
ARG build_env
ENV BUILD_ENV=${build_env}
COPY package.json package.json
COPY package-lock.json package-lock.json
COPY ${service_dir}/package.json ${service_dir}/package.json
COPY lib/gen/openapi/ lib/gen/openapi/
COPY lib/gen/jsonschema/ lib/gen/jsonschema/
WORKDIR /work/${service_dir}
RUN --mount=type=cache,target=/root/.npm \
    npm ci --ignore-scripts --include-workspace-root=true
COPY ${service_dir}/ /work/${service_dir}/
RUN npm run postinstall || true
RUN npm run build
# Ensure built files and directories are readable by the nonroot runtime user
# regardless of the host checkout umask.
RUN chmod -R a+rX dist

FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:856db4bb580bcae43603aeba041fb63ed778add6d65a48a09dcdf6005a271b2c AS static

ARG service_dir
WORKDIR /app
ENV STATIC_DIR=/app/static
COPY --from=builder /work/${service_dir}/dist/server/index.mjs /app/server/index.mjs
COPY --from=builder /work/${service_dir}/dist/static /app/static
EXPOSE 5555
CMD ["/app/server/index.mjs"]
