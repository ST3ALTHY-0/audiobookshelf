# Build explicitly; ABS never pulls or builds images while enabling a plugin.
ARG NODE_IMAGE=node@sha256:a0b9bf06e4e6193cf7a0f58816cc935ff8c2a908f81e6f1a95432d679c54fbfd
FROM ${NODE_IMAGE}
LABEL org.audiobookshelf.plugin-sdk="1"
COPY server/plugins/PluginError.js /sdk/PluginError.js
COPY server/plugins/runtime/Protocol.js server/plugins/runtime/worker.js server/plugins/runtime/sandboxTransport.js /sdk/runtime/
RUN mkdir /plugin && chmod 755 /plugin
USER 65532:65532
WORKDIR /plugin
ENTRYPOINT ["/usr/local/bin/node", "--max-old-space-size=128", "/sdk/runtime/sandboxTransport.js"]
