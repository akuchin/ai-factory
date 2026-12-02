# syntax=docker/dockerfile:1
ARG BASE=ghcr.io/akuchin/ai-factory/agent-base:1
FROM ${BASE}
ARG TARGETARCH
ARG ZULU_RELEASE=zulu25.38.109-ca-jdk25.0.5.0.3
ARG ZULU_SHA256_ARM64=6d773a4ed04d54eca6f0b8aa9d8829cdf7f5661024b6ac48ea155ab6b4ec9721
ARG ZULU_SHA256_AMD64=bb633b566fd501911a850d604d7d3abdfee657a88f2bbacb12e5ebc34727356f
ARG MONGODB_VERSION=8.0.38
USER root

RUN case "${TARGETARCH}" in \
      arm64) arch=aarch64; sum="${ZULU_SHA256_ARM64}" ;; \
      amd64) arch=x64; sum="${ZULU_SHA256_AMD64}" ;; \
      *) echo "unsupported: ${TARGETARCH}"; exit 1 ;; \
    esac \
 && file="${ZULU_RELEASE}-linux_${arch}.tar.gz" \
 && cd /tmp \
 && curl -fsSLO "https://cdn.azul.com/zulu/bin/${file}" \
 && echo "${sum}  ${file}" | sha256sum -c - \
 && mkdir -p /opt/java/zulu \
 && tar -xzf "${file}" -C /opt/java/zulu --strip-components=1 \
 && rm -f "/tmp/${file}"

RUN case "${TARGETARCH}" in arm64) arch=aarch64 ;; amd64) arch=x86_64 ;; *) echo "unsupported: ${TARGETARCH}"; exit 1 ;; esac \
 && apt-get update \
 && apt-get install -y --no-install-recommends libcurl4 \
 && rm -rf /var/lib/apt/lists/* \
 && name="mongodb-linux-${arch}-ubuntu2204-${MONGODB_VERSION}" \
 && cd /tmp \
 && curl -fsSLO "https://fastdl.mongodb.org/linux/${name}.tgz" \
 && curl -fsSL "https://fastdl.mongodb.org/linux/${name}.tgz.sha256" | sha256sum -c - \
 && tar -xzf "${name}.tgz" "${name}/bin/mongod" \
 && install -m 755 "${name}/bin/mongod" /usr/local/bin/mongod \
 && rm -rf "/tmp/${name}" "/tmp/${name}.tgz" \
 && mongod --version

ENV JAVA_HOME=/opt/java/zulu \
    PATH=/opt/java/zulu/bin:$PATH \
    GRADLE_USER_HOME=/cache/gradle
RUN java -version \
 && mkdir -p /cache/gradle \
 && chown -R agent:agent /cache

USER agent
