## Summary

**Problem**
- The run log can show a secret. This happens when the secret contains a quote, a backslash, or a line break, for example a multi-line secret file.

**Idea**
- Now the log first converts an event to JSON text and then looks for the secrets in that text. JSON writes a quote as `\"` and a line break as `\n`, so the original secret is no longer found.
- After the change, the log hides the secrets in each text field of the event first, and then converts the event to JSON. The search then sees the original characters, so each secret is found.

**What the agent will do**
1. Change the log writer in `apps/factory/src/events/log.ts` so that it hides the secrets in each text value before it converts the event to JSON.
2. Add a test to `apps/factory/test/events.test.ts` with a secret that contains a quote, a backslash, and a line break.

**Result**
- Before: a secret with special characters is visible in the run log and on the dashboard → After: the log shows `***` in its place.

**No change**
- The list of secrets, the rule that skips values shorter than 8 characters, the line format of the log, and the hiding of secrets in the evidence for the pull request.

**Risks and assumptions**
- Assumption: each event field is a text value, a number, or a fixed field name, so a secret can only be in a text value.

## Goal

The run log must not contain a secret, in raw form or in JSON-escaped form. This is also true when the secret contains `"`, `\`, or a control character.

## Current behavior

- `RunEventLog.emit` in `apps/factory/src/events/log.ts` writes `this.redactor.redact(JSON.stringify(event))`.
- `Redactor.redact` replaces each raw secret value with `***` with a plain substring search.
- `JSON.stringify` writes `"` as `\"`, `\` as `\\`, a new line as `\n`, and other control characters as `\uXXXX` or a short escape. A secret with such a character then does not match the serialized text. The secret goes to the log file, and the dashboard shows it.
- Secret values come from the user (`apps/factory/src/secrets.ts`, `secretValues`), and `activities.ts` adds them with `redactor.add`. A value with a quote or a backslash is therefore possible.

## Required behavior

- `RunEventLog.emit` replaces the secrets in each string value of the event before serialization. Then it serializes the event and writes the line.
- The line stays valid JSON. `LogTail` can read it.

## Requirements

- R1. When a secret contains `"`, `\`, and a new line, and an event text contains that secret, the log file contains neither the raw secret nor its JSON-escaped form (`JSON.stringify(secret).slice(1, -1)`).
- R2. In the case of R1, the parsed event (with `LogTail.read`) has `***` in place of the secret, and the other text stays the same.
- R3. A secret without special characters is hidden as before (the current test in `events.test.ts` still passes).
- R4. Each line of the log file stays valid JSON, also after a replacement.
- R5. The redaction applies to all string fields of the event (for example `text` of `log` and `message`, and `input` of `tool.call`), not only to `text`.
- R6. `Redactor`, its constructor, `add`, and `redact` keep the current signatures and behavior. `readEvidence` in `activities.ts` does not change.

## Design

- In `RunEventLog.emit`, replace
  `this.redactor.redact(JSON.stringify(event))`
  with
  `JSON.stringify(event, (_k, v: unknown) => (typeof v === 'string' ? this.redactor.redact(v) : v))`.
- Why this option and not the escaped forms in `Redactor`: the replacer works on the original characters, so it covers all escape forms of `JSON.stringify`. A search in the escaped text can also match in the middle of an escape sequence (after the first `\` of `\\`). Then `***` can make an invalid escape and break the JSON line. With the replacer, `JSON.stringify` writes `***` itself, so the line is always valid.
- Field names are fixed by the event types in `packages/shared/src/events.ts`, so they do not need redaction.
- The return value of `emit` stays the original event object, as now.

## Tests

In `apps/factory/test/events.test.ts`, in `describe('RunEventLog')`:

- T1 (R1, R2, R4): make a `Redactor` with a secret like `pa"ss\word\nline-two-secret` (at least 8 characters). Emit a `log` event with the text `before <secret> after`. Read the file. Check that the file contains neither the raw secret nor `JSON.stringify(secret).slice(1, -1)`. Check that each line parses with `JSON.parse`. Check that `LogTail.read` gives the text `before *** after`.
- T2 (R5): emit a `tool.call` event with the secret in `input`. Check that the file does not contain the secret in either form.
- The current test "numbers events, hides secrets, ..." must still pass (R3). The `secrets.test.ts` redactor test must still pass (R6).
- Run `pnpm` tests and the linter of the project.

## Out of scope

- Redaction of secrets that the agent changes, for example in base64 or cut into parts.
- Changes to `secretValues` or to the minimum length of a secret.
- Redaction of the event object that `emit` returns.
- Changes to `docs/DECISIONS.md`: the decision "the run log hides the values" stays; this change only makes it correct.
