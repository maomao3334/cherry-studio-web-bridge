# Cherry Studio Web Bridge

An independent, self-hosted browser bridge for Cherry Studio CN 2.2.3 on Linux x86-64. The browser renders the stock Cherry Studio frontend. An Electron main process runs under Xvfb and serves supported IPC calls over HTTP and events over Server-Sent Events. The gateway protects the profile with a single shared owner password. There is no remote desktop service.

## Run

Requirements are Docker Engine, Docker Compose v2, curl, OpenSSL, and a Linux amd64 container runtime.

```sh
mkdir -p vendor
curl --fail --location --output vendor/Cherry-Studio-CN-2.2.3-linux-x64.AppImage \
  https://gitcode.com/CherryHQ/cherry-studio/releases/download/v2.2.3/Cherry-Studio-CN-2.2.3-linux-x64.AppImage
printf 'CHERRY_PASSWORD=%s\n' "$(openssl rand -hex 24)" > .env
chmod 600 .env
docker compose up --build -d
docker compose logs -f cherry
```

Open `http://127.0.0.1:8080` and use the password in `.env`. The build checks the official AppImage against the pinned SHA-256 digest before extraction. For a different local port, change `CHERRY_PORT` and `CHERRY_ORIGIN` together. `docker compose down` preserves the app profile in the named volume.

The container is configured to restart when the Docker daemon starts, unless it was explicitly stopped. On WSL, Docker can only run while the WSL distribution is running; starting the distribution again allows Docker to restart the container. For an always-available server, use a continuously running Linux host or a managed Docker environment.

## Deployment scope

Use one instance per trusted owner. Browser sessions share its profile, API keys, conversation history, and data. The default port binds to loopback. For remote use, place the service behind a trusted HTTPS reverse proxy that preserves the Host and Origin headers and disables buffering for `/__cs/events`. Set `CHERRY_ORIGIN` to the external HTTPS origin. Do not mount host home directories, runtime sockets, or private host credentials. The container runs as a non-root user with Electron's sandbox disabled. It has no hardened public or multi-tenant deployment claim.

The bridge includes the stock chat and settings screens, browser downloads, and knowledge-base creation, document upload, and keyword retrieval. A configured embedding provider is needed for vector retrieval. The file picker supports individual files up to 32 MiB. Desktop IPC is filtered. Native desktop agents, system shell integrations, automatic installation of updates, folder and URL ingestion, and other desktop-only workflows are outside the supported scope. An AI provider account and API key are needed for normal model use.

## Verification status

The earlier browser-bridge implementation was tested on a remote server. This Docker packaging is a separate build: it has been built and checked for sign-in, original interface loading, an IPC call, an SSE connection, and knowledge-base upload, indexing, and keyword retrieval using a synthetic document. A complete model-generated conversation and full feature parity have not yet been verified in this Docker build. Treat this release as experimental.

## Sources and license

This bridge is published under [AGPL-3.0](LICENSE). Cherry Studio is an upstream project from [CherryHQ](https://github.com/CherryHQ/cherry-studio). See the [v2.2.3 source tag](https://github.com/CherryHQ/cherry-studio/tree/v2.2.3) and [upstream license](https://github.com/CherryHQ/cherry-studio/blob/v2.2.3/LICENSE). The image is built locally from the official upstream binary. The repository includes the bridge source and the full ASAR patch used during the build. Cherry Studio names and artwork belong to their respective owners.
