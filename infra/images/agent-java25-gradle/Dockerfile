# syntax=docker/dockerfile:1
# An agent image for Java projects with Gradle, for example your-org/catalog-api:
#   Azul Zulu JDK 25         the JDK of the build and the tests. The factory makes no native image: CI makes it.
#   mongod                   a local MongoDB for the tests. The agent container has no Docker socket,
#                            so Testcontainers and the docker-compose plugin cannot start MongoDB.
# Gradle is not in the image: the project uses its Gradle wrapper. Micronaut, Log4j 2, the MongoDB driver,
# and Lombok are Gradle dependencies. Gradle keeps them in /cache/gradle: the runner keeps it in a volume.
#
# The image contains only public tools: no code of the private repositories and no secrets.
# Build: pnpm images
ARG BASE=factory/agent-base:1
FROM ${BASE}
ARG TARGETARCH
# The Zulu release and the SHA-256 sums of its archives: https://api.azul.com/metadata/v1/zulu/packages/
ARG ZULU_RELEASE=zulu25.38.109-ca-jdk25.0.5.0.3
ARG ZULU_SHA256_ARM64=6d773a4ed04d54eca6f0b8aa9d8829cdf7f5661024b6ac48ea155ab6b4ec9721
ARG ZULU_SHA256_AMD64=bb633b566fd501911a850d604d7d3abdfee657a88f2bbacb12e5ebc34727356f
# MongoDB has no Debian 12 build for arm64. The Ubuntu 22.04 build works on Debian 12 (glibc 2.35 <= 2.36).
ARG MONGODB_VERSION=8.0.38
USER root

# Azul Zulu: the release archive with a check of its SHA-256 sum.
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

# mongod only: the release archive with a check of its SHA-256 sum. mongod needs libcurl4.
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

# MONGODB_URI: Micronaut reads it as mongodb.uri. Micronaut Test Resources then does not start a container.
# The prepare script of the project starts mongod: mongod --fork --dbpath /tmp/mongo --logpath /tmp/mongo.log
ENV JAVA_HOME=/opt/java/zulu \
    PATH=/opt/java/zulu/bin:$PATH \
    GRADLE_USER_HOME=/cache/gradle \
    MONGODB_URI=mongodb://localhost:27017
RUN java -version \
 && mkdir -p /cache/gradle \
 && chown -R agent:agent /cache

USER agent
