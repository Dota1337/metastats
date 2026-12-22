# Eigener Rechenplatz fuer GitHub-Laeufe (Start: metastats-gh-runner.sh).
# Bauen auf der Box: /usr/local/bin/metastats-gh-runner.sh bauen
# Node, gh und der Runner kommen als feste Version mit Pruefsumme. Der Runner
# aktualisiert sich danach selbst (GitHub verlangt hoechstens 63 Tage Rueckstand).
FROM ubuntu:24.04

ARG NODE_VERSION=22.24.0
ARG NODE_SHA256=d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2
ARG GH_VERSION=2.108.0
ARG GH_SHA256=76a64c047e63e296c7dc193ec56918dd852b6da8f1dbeeab5e60eb1faed01b7f
ARG RUNNER_VERSION=2.339.1
ARG RUNNER_SHA256=54f810059f43463d2caf9d57fec2fc04fab8f57fd207c6d77be57ff7f07ba11f

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git jq openssh-client tar xz-utils unzip zip gawk procps tini libicu74 libssl3t64 zlib1g \
 && curl -sSLf -o /tmp/node.tar.xz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
 && echo "${NODE_SHA256}  /tmp/node.tar.xz" | sha256sum -c - \
 && tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 --no-same-owner \
 && curl -sSLf -o /tmp/gh.deb "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_amd64.deb" \
 && echo "${GH_SHA256}  /tmp/gh.deb" | sha256sum -c - \
 && dpkg -i /tmp/gh.deb \
 && rm -rf /tmp/* /var/lib/apt/lists/* \
 && useradd --uid 1001 --create-home --shell /bin/bash runner

USER runner
WORKDIR /home/runner/actions
RUN curl -sSLf -o /tmp/r.tar.gz "https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/actions-runner-linux-x64-${RUNNER_VERSION}.tar.gz" \
 && echo "${RUNNER_SHA256}  /tmp/r.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/r.tar.gz && rm /tmp/r.tar.gz \
 && mkdir -p _work /home/runner/toolcache
COPY entrypoint.sh aufraeumen.sh /opt/metastats/
ENV LANG=C.UTF-8 RUNNER_TOOL_CACHE=/home/runner/toolcache AGENT_TOOLSDIRECTORY=/home/runner/toolcache \
    ACTIONS_RUNNER_HOOK_JOB_STARTED=/opt/metastats/aufraeumen.sh RUNNER_MANUALLY_TRAP_SIG=1
ENTRYPOINT ["/usr/bin/tini", "--", "/bin/bash", "/opt/metastats/entrypoint.sh"]
