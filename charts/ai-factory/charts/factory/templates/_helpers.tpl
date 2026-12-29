{{- define "factory.name" -}}{{ .Release.Name }}-factory{{- end -}}

{{- define "factory.noVolume" -}}
{{- if eq (toString .Values.persistence.enabled) "false" }}true{{ end -}}
{{- end -}}

{{- define "factory.image" -}}
{{ .Values.image.repository }}:{{ default .Chart.AppVersion .Values.image.tag }}
{{- end -}}

{{- define "factory.labels" -}}
app.kubernetes.io/name: factory
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end -}}

{{- define "factory.selector" -}}
app.kubernetes.io/name: factory
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "factory.sessionSecret" -}}
{{ default (printf "%s-session" (include "factory.name" .)) .Values.sessionKey.existingSecret }}
{{- end -}}

{{- define "factory.database" -}}
{{- $db := .Values.global.externalDatabase -}}
{{- if $db.host -}}
host: {{ $db.host }}
port: {{ $db.port }}
user: {{ $db.user }}
database: {{ $db.database }}
secret: {{ required "global.externalDatabase.existingSecret is required with an external database." $db.existingSecret }}
key: {{ $db.existingSecretPasswordKey }}
{{- else -}}
host: ai-factory-postgresql
port: 5432
user: factory
database: factory
secret: ai-factory-postgresql
key: password
{{- end -}}
{{- end -}}

{{- define "factory.temporalAddress" -}}
{{ default "ai-factory-temporal-frontend:7233" .Values.global.externalTemporal.address }}
{{- end -}}
