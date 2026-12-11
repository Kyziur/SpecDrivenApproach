# Agent factory: a Paseo daemon with OMP that Paseo Hub dispatches SDD work to.
# This file belongs to the product: add the toolchain its build and acceptance tests need in the marked section.
ARG PASEO_VERSION=0.19.2
FROM ghcr.io/getpaseo/paseo:${PASEO_VERSION}

USER root

# GitHub CLI from GitHub's apt repository (Debian's package is too old for current gh features).
RUN install -d -m 0755 /etc/apt/keyrings \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \
 && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
    > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends gh ripgrep socat unzip \
 && rm -rf /var/lib/apt/lists/*

# OMP prebuilt binary, pinned. The binary cannot update itself here: rebuild the image to upgrade.
ARG OMP_VERSION=19.4.11
RUN curl -fsSL https://omp.sh/install | PI_INSTALL_DIR=/usr/local/bin sh -s -- --binary --ref "v${OMP_VERSION}" \
 && omp --version

# FigCraft CLI, pinned and checksum-verified: agents read the design source in docs/design through its MCP server
# (headless, confined to the run's worktree by .omp/mcp.json). Needs glibc 2.35+; the Debian 12 base has 2.36.
ARG FIGCRAFT_VERSION=0.20.0
RUN cd /tmp \
 && base="https://github.com/storytold/figcraft/releases/download/v${FIGCRAFT_VERSION}" \
 && file="figcraft-${FIGCRAFT_VERSION}-linux-$(uname -m).tar.gz" \
 && curl -fsSLO "${base}/${file}" && curl -fsSLO "${base}/SHA256SUMS.txt" \
 && grep " ${file}\$" SHA256SUMS.txt | sha256sum -c - \
 && mkdir -p /opt/figcraft && tar -xzf "${file}" --strip-components 1 -C /opt/figcraft \
 && ln -s /opt/figcraft/bin/figcraft-cli /usr/local/bin/figcraft-cli \
 && rm -f "${file}" SHA256SUMS.txt \
 && figcraft-cli --version

# Start: provider config (only OMP), local Hub forwarding, then the stock entrypoint (see start-daemon.sh).
COPY configure-daemon.mjs start-daemon.sh /usr/local/lib/sdd-factory/
# A Windows checkout may have turned the script's line endings into CRLF, which /bin/sh cannot run.
RUN sed -i 's/\r$//' /usr/local/lib/sdd-factory/start-daemon.sh && chmod 0755 /usr/local/lib/sdd-factory/start-daemon.sh
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/lib/sdd-factory/start-daemon.sh"]

# ---- Product toolchain: SDKs, browsers and services the acceptance tests need (e.g. dotnet, playwright) ----

# The base entrypoint needs root for first-run volume setup and then runs the daemon and agents as `paseo`.
