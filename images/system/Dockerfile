ARG RUNTIME_IMAGE=ghcr.io/lucasmeijer/agents-in-the-cloud-docker@sha256:089aca327a3322d7ee2a547a87b5abe1440c59728daa0ce63b43abcbd908ddc1
FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS bun
FROM bun AS supervisor-aot
COPY .build/supervisor.js .build/client.js .build/design-system.css /opt/agents-in-the-cloud-system/
RUN bun compile --compile-in-place --no-compile-runtime /opt/agents-in-the-cloud-system/supervisor.js --outfile /opt/agents-in-the-cloud-system/supervisor.aot \
 && rm /opt/agents-in-the-cloud-system/supervisor.js
FROM ghcr.io/tailscale/tailscale:v1.102.3@sha256:8c42c4574ab066384fcb72f69e086a2ff1dd3652eb6f56856cee34bcf0d2f680 AS tailscale
FROM ${RUNTIME_IMAGE}
# Keep incident-response tools in the System image, not the shared Docker runtime.
# Profiling needs host kernel support/permissions; installing systemd only supplies
# its diagnostic commands (the container still runs the AgentsInTheCloud supervisor).
RUN apt-get update && apt-get install -y --no-install-recommends \
    atop bpfcc-tools bpftrace btop coreutils dnsutils htop iftop \
    iotop-c iproute2 iputils-ping linux-perf lsof mtr-tiny ncdu nethogs \
    nftables procps psmisc smem strace sysstat systemd tcpdump util-linux \
    && rm -rf /var/lib/apt/lists/*
LABEL org.opencontainers.image.source="https://github.com/lucasmeijer/atelier" \
      org.opencontainers.image.title="AgentsInTheCloud System"
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY --from=tailscale /usr/local/bin/tailscale /usr/local/bin/tailscale
COPY --from=tailscale /usr/local/bin/tailscaled /usr/local/bin/tailscaled
COPY --from=supervisor-aot /opt/agents-in-the-cloud-system/ /opt/agents-in-the-cloud-system/
ENTRYPOINT ["/usr/bin/tini", "--", "bun", "--aot-program-file", "/opt/agents-in-the-cloud-system/supervisor.aot"]
CMD []
