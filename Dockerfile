FROM ubuntu:22.04 AS app
WORKDIR /opt
COPY vendor/Cherry-Studio-CN-2.2.3-linux-x64.AppImage /tmp/cherry.AppImage
RUN test "$(dpkg --print-architecture)" = amd64 && \
    echo '9c4b2829e43d59d5c977ef5e74172592ed29d954a4f13d1bc0d3910b0154d744  /tmp/cherry.AppImage' | sha256sum -c - && \
    chmod 0755 /tmp/cherry.AppImage && \
    /tmp/cherry.AppImage --appimage-extract >/dev/null && \
    rm /tmp/cherry.AppImage && \
    mv squashfs-root cherry-studio

FROM ubuntu:22.04
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl dbus-x11 fonts-noto-cjk fonts-noto-color-emoji libasound2 libgbm1 \
    libgtk-3-0 libnotify4 libnss3 libsecret-1-0 libxss1 libxtst6 xauth xvfb \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --home-dir /data --no-create-home cherry \
    && install -d -m 0700 -o 10001 -g 10001 /data
COPY --from=app /opt/cherry-studio /opt/cherry-studio
COPY gateway.cjs bridge.cjs browser-shim.js patch-asar.cjs entrypoint.sh /opt/bridge/
RUN ELECTRON_RUN_AS_NODE=1 /opt/cherry-studio/CherryStudio /opt/bridge/patch-asar.cjs /opt/cherry-studio/resources/app.asar
ENV HOME=/data LANG=C.UTF-8 CS_BRIDGE=/opt/bridge/bridge.cjs ELECTRON_DISABLE_SECURITY_WARNINGS=1
USER 10001:10001
WORKDIR /data
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=60s CMD curl -fsS http://127.0.0.1:8080/healthz || exit 1
ENTRYPOINT ["/bin/bash", "/opt/bridge/entrypoint.sh"]
