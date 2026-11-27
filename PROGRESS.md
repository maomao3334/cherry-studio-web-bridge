# Progress

- Recovered the generic Electron main process and browser preload bridge design from the original development history.
- Created a separate Docker build, single-owner gateway, and matching-source package under AGPL-3.0.
- Verified the local CN 2.2.3 AppImage against the official release manifest and pinned its SHA-256 in the build.
- In an isolated container, Edge loaded the original chat screen after password sign-in. Verified a real Electron IPC call and opened a browser SSE connection.
- In a temporary profile, verified browser upload, BM25 indexing and one relevant hit from an original Cherry Studio knowledge base using a synthetic TXT file.
- Docker daemon logs show a graceful shutdown when the WSL environment stopped; the test container had no restart policy. Compose now uses `unless-stopped` so the container can restart when Docker starts again.
- Prepared public source release; documented the Docker build's verification limits separately from the earlier server deployment.
