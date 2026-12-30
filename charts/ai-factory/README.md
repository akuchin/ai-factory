# AI Factory Helm chart

This chart installs AI Factory in a Kubernetes cluster: the factory with the dashboard, the MCP server, Temporal, and PostgreSQL.
Temporal and PostgreSQL are public charts. Each of them can be off.

## Install

1. Make the `Secret` objects that you need (see [Secrets](#secrets)).
2. Write a values file with the text of `factory.yaml` in `factory.config`:

   ```yaml
   factory:
     existingSecret: factory-env
     dockerHost: ssh://factory@runner.example.com
     secrets:
       ssh: factory-ssh
     config: |
       publicUrl: https://factory.example.com
       gitAuthor: { name: Factory, email: factory@example.com }
       authProviders: [...]
       runners:
         - name: server
           type: docker
           host: ssh://factory@runner.example.com
           slots: 1
           labels: [linux]
       repositories:
         - repo: org/one
           tokenEnv: ONE_TOKEN
           runsOn: [linux]
   ingress:
     enabled: true
     className: nginx
     hosts:
       - host: factory.example.com
   ```

3. Install the chart of a release from the registry:

   ```sh
   helm install factory oci://ghcr.io/akuchin/ai-factory/charts/ai-factory --version <version> -f values.yaml
   ```

   Or install the chart from this repository:

   ```sh
   helm repo add temporal https://go.temporal.io/helm-charts
   helm dependency build charts/ai-factory
   helm install factory charts/ai-factory -f values.yaml
   ```

The image tag is the `appVersion` of the chart. A chart of a release has the version of the release. For another tag, set `factory.image.tag` and `mcp.image.tag`.
The chart needs one release in one namespace: the services of PostgreSQL and Temporal have fixed names (`ai-factory-postgresql`, `ai-factory-temporal-frontend`).

## Main values

| Value | Meaning |
| --- | --- |
| `factory.config` | The text of `factory.yaml`. Or set `factory.existingConfigMap` (a ConfigMap with the key `factory.yaml`). |
| `factory.existingSecret` | A `Secret` whose keys become environment variables. |
| `factory.dockerHost` | `DOCKER_HOST`, for example `ssh://user@runner`. Empty: not set. |
| `factory.persistence.size`, `.storageClass`, `.existingClaim` | The volume `/data`. The chart keeps it on `helm uninstall`. With `storage.type` `azure-blob` or `s3` in `factory.config`, the task branches, the logs of finished runs, and the screenshots are in the cloud store. The volume keeps the mirrors and the logs of the runs in progress. |
| `factory.persistence.enabled` | Default `true`. With `false`, there is no volume claim: `/data` is an `emptyDir`, and `existingClaim` is not used. See "Run with no volume". |
| `factory.readOnlyRootFilesystem` | Default `true`. |
| `factory.image.repository`, `.tag`, `.pullPolicy` | The factory image. An empty `tag` is the `appVersion` of the chart. |
| `factory.imagePullSecrets`, `mcp.imagePullSecrets` | The registry logins for private images. |
| `factory.resources`, `.nodeSelector`, `.tolerations`, `.affinity` | The usual pod settings of the factory. `mcp.*` has the same keys. |
| `factory.podAnnotations` | The annotations of the factory pod. |
| `factory.terminationGracePeriodSeconds` | The time to stop the factory pod. Default `15`. |
| `mcp.enabled`, `mcp.allowedOrigins`, `mcp.ingress` | The MCP server. |
| `mcp.image.repository`, `.tag`, `.pullPolicy` | The MCP image. An empty `tag` is the `appVersion` of the chart. |
| `ingress.*` | The Ingress of the dashboard (`className`, `annotations`, `hosts`, `tls`). |
| `temporal.enabled`, `postgresql.enabled` | Each is on by default. |
| `temporal.web.enabled` | The Temporal Web UI. On by default. It has no login: do not give it an Ingress. Open it with `kubectl port-forward`. |

`factory.yaml` is a ConfigMap and the pod cannot write it. The settings page is read only: it has a "Copy" button in place of a save.

To change the configuration:

1. Change `factory.config` (or the ConfigMap of `factory.existingConfigMap`) and run `helm upgrade`.
2. The kubelet updates the file in the pod in about one minute.
3. The factory reads the file at each `configWatchSeconds` and applies a new version with no restart. A file with errors is not applied: the old configuration stays and the log has the errors.

A change of a key that needs a restart (the settings page shows "Restart needed" and the log names the keys) applies only after `kubectl rollout restart deployment/<name>`.
The factory pod is one replica with the strategy `Recreate`.

## Docker hosts

The pod has no Docker socket. Thus:

- Each runner needs `host: ssh://user@host`. A runner with `host: local` stops the start with a message.
- The CLI translator (agent `claude-code`, `copilot-cli`, or `opencode`, with `translation.languages`) starts a container with the `docker` command. Set `factory.dockerHost` to an `ssh://` host, or set `translation.languages: []`. Without this, the start stops with a message.

## Secrets

You make these `Secret` objects. The chart reads them and does not copy them.

| Value | Mounted at | Keys |
| --- | --- | --- |
| `factory.existingSecret` | environment | `FACTORY_APP_ID`, `FACTORY_APP_KEY`, `FACTORY_SMTP_USER`, `FACTORY_SMTP_PASSWORD`, `CLAUDE_CODE_OAUTH_TOKEN`, `COPILOT_GITHUB_TOKEN`, `AZURE_*`, `AWS_*`, the `tokenEnv` variables, and the project secrets with the source `env` |
| `factory.secrets.ssh` | `/ssh` | `id_ed25519`, `known_hosts` |
| `factory.secrets.docker` | `/docker` | `config.json` |
| `factory.secrets.azure` | `/azure` | `federation.key` |
| `factory.secrets.files` | `/secrets` | the project secret files |
| `factory.sessionKey.existingSecret` | environment | `FACTORY_SESSION_KEY`. Empty: the chart makes a random key and keeps it on `helm upgrade`. |

The files have the mode `0440`. `factory.extraEnv` and `factory.extraEnvFrom` add more environment.

## External PostgreSQL and Temporal

Set `postgresql.enabled: false` and `global.externalDatabase`: `host`, `port`, `user`, `database`, and `existingSecret` with `existingSecretPasswordKey`.
Set `temporal.enabled: false` and `global.externalTemporal.address`. This Temporal must have the namespace of `temporal.namespace` in `factory.config` (default `default`).
The `global` keys are used because a subchart cannot read the values of its parent.

With `temporal.enabled: true` and an external database, set the data stores of Temporal in
`temporal.server.config.persistence.datastores` (`connectAddr`, `user`, `existingSecret`).
The databases `temporal` and `temporal_visibility` must exist.

## Limits

- Runners are `ssh://` hosts only.
- The PostgreSQL chart uses the images `bitnamilegacy/postgresql` and `bitnamilegacy/os-shell`. They get no security updates. To use another image, set `postgresql.image.*` and `postgresql.volumePermissions.image.*`, or use an external database.
- The Temporal of the chart has only the namespace `default`, with a retention of `30d`. To use another `temporal.namespace` in `factory.config`, add it to `temporal.server.config.namespaces.namespace`.
- The pod runs as the user 1000. The image must permit this.

## Ingress and login

`ingress.enabled: true` gives the dashboard to everyone who reaches the host. Set `authProviders` in `factory.config` first: with no `authProviders` and a `publicUrl` that is not a loopback address, the factory does not start.
The host of `publicUrl` in `factory.config` must be the first host of `ingress.hosts`. Else the render fails.
`mcp.ingress` has the same keys. The MCP server needs an `Authorization` header of the API token, and a reverse proxy should give TLS.

## Run with no volume

With a cloud store, the factory needs no persistent volume. The logs of active runs are in PostgreSQL, so they are not lost with the pod.

1. Set `storage` with type `azure-blob` or `s3` in `factory.config`, and start one time with the volume. This start uploads the task branches, the logs, and the screenshots.
2. Set `factory.persistence.enabled: false` and upgrade. The chart fails when `storage` is not a cloud store. With `factory.existingConfigMap`, the chart cannot read the store: make sure that it is a cloud store.
3. The chart keeps the old PVC. Delete it by hand.

The mirrors then use the disk of the node, and the factory makes them again after each start of the pod. The logs of the runs in progress are lost with the pod. Do not go back to an older version while tasks are open.
