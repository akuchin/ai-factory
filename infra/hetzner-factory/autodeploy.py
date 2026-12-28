#!/usr/bin/env python3
"""Deploy a new factory image from GHCR and check the factory. Only the Python standard library.

  autodeploy.py deploy [--force]   Deploy the images of the tag "latest" if they are new (factory, docs).
  autodeploy.py check              Check the factory and ping healthchecks.io.
  autodeploy.py status             Show the state of the last deploy.

See "Automatic deploy" in the README of this folder.
"""

import argparse
import fcntl
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

SERVICE = "factory"
DOCS_SERVICE = "docs"
HEALTH_URL = "http://127.0.0.1:8080/api/health"
REVISION_LABEL = "org.opencontainers.image.revision"
PROBES = 3
PROBE_INTERVAL_S = 20
UP_TIMEOUT_S = 240
MAX_FAILED = 20
BAD_RESULTS = ("check-failed", "rolled-back", "rollback-failed")

# The folder with compose.yaml. The default is ~/ai-factory.
PROJECT_DIR = Path(os.environ.get("AUTODEPLOY_DIR", Path.home() / "ai-factory"))
STATE_DIR = PROJECT_DIR / ".autodeploy"
STATE_FILE = STATE_DIR / "state.json"
LOCK_FILE = STATE_DIR / "lock"
PAUSE_FILE = PROJECT_DIR / "autodeploy.pause"


class Fail(Exception):
    pass


def log(message):
    print(f"{datetime.now(timezone.utc).isoformat(timespec='seconds')} {message}", flush=True)


def now():
    return int(time.time())


def run(args, timeout=120, extra_env=None):
    env = {**os.environ, **(extra_env or {})}
    try:
        p = subprocess.run(args, cwd=PROJECT_DIR, env=env, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise Fail(f"{' '.join(args[:4])}: no result after {timeout} s")
    if p.returncode != 0:
        raise Fail(f"{' '.join(args[:4])}: exit {p.returncode}\n{tail(p.stdout + p.stderr)}")
    return p.stdout


def tail(text, lines=20):
    return "\n".join(text.strip().splitlines()[-lines:])


def compose(*args, timeout=120, extra_env=None):
    return run(["docker", "compose", *args], timeout=timeout, extra_env=extra_env)


def load_state():
    try:
        return json.loads(STATE_FILE.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def save_state(state):
    STATE_DIR.mkdir(mode=0o700, exist_ok=True)
    tmp = STATE_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=2))
    tmp.replace(STATE_FILE)


def lock(blocking):
    STATE_DIR.mkdir(mode=0o700, exist_ok=True)
    f = open(LOCK_FILE, "w")
    try:
        fcntl.flock(f, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
    except BlockingIOError:
        f.close()
        return None
    return f


def split_image(image):
    name, _, digest = image.partition("@")
    slash = name.rfind("/")
    colon = name.rfind(":")
    if colon > slash:
        return name[:colon], name[colon + 1 :]
    return name, "latest" if not digest else ""


def container_ids(service):
    return compose("ps", "-a", "-q", service).split()


def configured_image(service=SERVICE):
    ids = container_ids(service)
    if not ids:
        raise Fail(f"The {service} container does not exist. Start it once with 'docker compose up -d --wait'.")
    return json.loads(run(["docker", "inspect", ids[0]]))[0]["Config"]["Image"]


def remote_digest(image):
    out = run(["docker", "buildx", "imagetools", "inspect", image, "--format", "{{json .Manifest}}"], timeout=60)
    return json.loads(out)["digest"]


def container(service=SERVICE):
    ids = container_ids(service)
    if not ids:
        return None
    c = json.loads(run(["docker", "inspect", ids[0]]))[0]
    state = c["State"]
    return {
        "id": c["Id"],
        "image_id": c["Image"],
        "status": state["Status"],
        "health": (state.get("Health") or {}).get("Status", "none"),
        "restarts": c.get("RestartCount", 0),
    }


def image_info(ref):
    i = json.loads(run(["docker", "image", "inspect", ref]))[0]
    labels = (i.get("Config") or {}).get("Labels") or {}
    return {
        "digests": {d.partition("@")[2] for d in i.get("RepoDigests") or []},
        "revision": labels.get(REVISION_LABEL, "unknown")[:12],
    }


def http_ok():
    try:
        with urllib.request.urlopen(HEALTH_URL, timeout=5) as r:
            return r.status == 200
    except (urllib.error.URLError, OSError):
        return False


def health_problem(c):
    if c is None:
        return "the factory container does not exist"
    if c["status"] != "running":
        return f"the factory container is {c['status']}"
    if c["health"] != "healthy":
        return f"the factory container is {c['health']}"
    if not http_ok():
        return f"{HEALTH_URL} does not answer"
    return None


def up_and_probe():
    try:
        compose("up", "-d", "--no-deps", "--wait", "--wait-timeout", str(UP_TIMEOUT_S), SERVICE, timeout=UP_TIMEOUT_S + 60)
    except Fail as e:
        return str(e)
    first = container()
    for _ in range(PROBES):
        time.sleep(PROBE_INTERVAL_S)
        c = container()
        problem = health_problem(c)
        if problem:
            return problem
        if c["id"] != first["id"] or c["restarts"] != first["restarts"]:
            return "the factory container restarted"
    return None


def record(state, result, digest, revision, message):
    state["last"] = {"time": now(), "result": result, "digest": digest, "revision": revision, "message": message}
    if result in ("check-failed", "rolled-back", "rollback-failed"):
        failed = [d for d in state.get("failed", []) if d != digest]
        state["failed"] = (failed + [digest])[-MAX_FAILED:]
    save_state(state)
    log(f"{result}: {revision} {message}")


def deploy_docs():
    if not container_ids(DOCS_SERVICE):
        return
    image = configured_image(DOCS_SERVICE)
    repo, tag = split_image(image)
    if tag != "latest":
        return
    digest = remote_digest(image)
    current = container(DOCS_SERVICE)
    if digest in image_info(current["image_id"])["digests"]:
        return
    compose("pull", "-q", DOCS_SERVICE, timeout=600)
    compose("up", "-d", "--no-deps", "--wait", "--wait-timeout", "60", DOCS_SERVICE, timeout=120)
    log(f"Docs deployed: {image_info(f'{repo}:latest')['revision']}.")


def old_images(repo, keep):
    used = {json.loads(line) for line in run(["docker", "inspect", "--format", "{{json .Image}}", *all_containers()]).splitlines()}
    rows = run(["docker", "images", "--no-trunc", "--digests", "--format", "{{.Repository}} {{.Tag}} {{.ID}} {{.Digest}}"])
    refs = []
    for row in rows.splitlines():
        name, tag, image_id, digest = row.split()
        if name == repo and tag == "<none>" and digest.startswith("sha256:") and image_id not in used | keep:
            refs.append(f"{repo}@{digest}")
    return refs


def all_containers():
    return run(["docker", "ps", "-a", "-q", "--no-trunc"]).split()


def remove_old_images(repo, previous):
    # An image that was pulled by digest is not dangling, so "docker image prune" does not remove it.
    try:
        refs = old_images(repo, {previous})
        run(["docker", "image", "prune", "-f"])
    except Fail as e:
        log(f"Image cleanup failed: {e}")
        return
    for ref in refs:
        try:
            run(["docker", "rmi", ref])
            log(f"Removed the old image {ref}.")
        except Fail as e:
            log(f"Image cleanup failed: {e}")


def deploy(force):
    held = lock(blocking=False)
    if held is None:
        log("Another deploy runs.")
        return 0
    try:
        deploy_docs()
    except Fail as e:
        log(f"Docs deploy failed: {e}")
    state = load_state()
    if PAUSE_FILE.exists() and not force:
        log(f"Paused: {PAUSE_FILE} exists.")
        return 0
    image = configured_image()
    repo, tag = split_image(image)
    if tag != "latest":
        log(f"The image is pinned ({image}). No automatic deploy.")
        return 0
    digest = remote_digest(image)
    current = container()
    current_info = image_info(current["image_id"]) if current else None
    if current_info and digest in current_info["digests"]:
        return 0
    if digest in state.get("failed", []) and not force:
        return 0

    try:
        return deploy_image(state, repo, digest, current, current_info)
    finally:
        remove_old_images(repo, state.get("previous"))


def deploy_image(state, repo, digest, current, current_info):
    ref = f"{repo}@{digest}"
    run(["docker", "pull", "-q", ref], timeout=900)
    new = image_info(ref)
    revision = new["revision"]
    log(f"New image {ref} ({revision}).")
    try:
        out = compose(
            "run", "--rm", "--no-deps", "-T", SERVICE, "node", "--import", "tsx", "src/check.ts",
            timeout=180, extra_env={"FACTORY_IMAGE": ref},
        )
        log(tail(out))
    except Fail as e:
        record(state, "check-failed", digest, revision, f"Preflight failed. The old version runs.\n{e}")
        return 1

    run(["docker", "tag", ref, f"{repo}:latest"])
    problem = up_and_probe()
    if problem is None:
        if current:
            state["previous"] = current["image_id"]
        record(state, "deployed", digest, revision, "")
        return 0
    if current is None:
        record(state, "rollback-failed", digest, revision, f"{problem}. No previous version.")
        return 1

    log(f"Rollback: {problem}")
    run(["docker", "tag", current["image_id"], f"{repo}:latest"])
    second = up_and_probe()
    if second is None:
        record(state, "rolled-back", digest, revision, f"{problem}. The previous version {current_info['revision']} runs again.")
    else:
        record(state, "rollback-failed", digest, revision, f"{problem}. Rollback: {second}")
    return 1


def ping(url, failed, body):
    if not url:
        log("HC_PING_URL is not set. No ping.")
        return
    req = urllib.request.Request(url + ("/fail" if failed else ""), data=body.encode()[:90_000], method="POST")
    try:
        urllib.request.urlopen(req, timeout=10).close()
    except (urllib.error.URLError, OSError) as e:
        log(f"Ping failed: {e}")


def check(stale_after):
    state = load_state()
    problems = []
    lines = []

    held = lock(blocking=False)
    c = container()
    info = image_info(c["image_id"]) if c else None
    if held is None:
        lines.append("A deploy runs. The container is not checked.")
    else:
        held.close()
        problem = health_problem(c)
        if problem:
            problems.append(problem)
    if info:
        lines.append(f"Running: {info['revision']}.")

    try:
        image = configured_image()
        _, tag = split_image(image)
        digest = remote_digest(image) if tag == "latest" else None
        state.pop("registry_error_since", None)
    except Fail as e:
        digest = None
        since = state.setdefault("registry_error_since", now())
        if now() - since > stale_after:
            problems.append(f"No access to the registry for {(now() - since) // 60} min: {e}")
        else:
            lines.append(f"No access to the registry: {e}")

    if digest and info and digest not in info["digests"]:
        pending = state.get("pending") or {}
        since = pending.get("since") if pending.get("digest") == digest else None
        since = since or now()
        state["pending"] = {"digest": digest, "since": since}
        age = now() - since
        last = state.get("last") or {}
        if last.get("digest") == digest and last.get("result") in BAD_RESULTS:
            problems.append(f"The new version {last['revision']} is not deployed: {last['result']}.\n{last['message']}")
        elif age > stale_after:
            reason = f"{PAUSE_FILE.name} exists" if PAUSE_FILE.exists() else "see 'journalctl -t ai-factory-deploy'"
            problems.append(f"A new version waits for {age // 60} min ({reason}).")
        else:
            lines.append(f"A new version waits for {age // 60} min.")
    elif digest:
        state.pop("pending", None)
    save_state(state)

    body = "\n".join(problems + lines) or "OK"
    log(body)
    ping(os.environ.get("HC_PING_URL", "").rstrip("/"), bool(problems), body)
    return 1 if problems else 0


def status():
    print(json.dumps(load_state(), indent=2))
    c = container()
    if c:
        print(f"Container: {c['status']}, {c['health']}, revision {image_info(c['image_id'])['revision']}.")
    docs = container(DOCS_SERVICE)
    if docs:
        print(f"Docs: {docs['status']}, revision {image_info(docs['image_id'])['revision']}.")
    print(f"Pause: {'on' if PAUSE_FILE.exists() else 'off'} ({PAUSE_FILE}).")
    return 0


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="command", required=True)
    d = sub.add_parser("deploy")
    d.add_argument("--force", action="store_true", help="ignore the pause and a failed image")
    c = sub.add_parser("check")
    c.add_argument("--stale-after", type=int, default=3600, help="seconds that a new version can wait (default 3600)")
    sub.add_parser("status")
    a = p.parse_args()
    try:
        if a.command == "deploy":
            return deploy(a.force)
        if a.command == "check":
            return check(a.stale_after)
        return status()
    except Fail as e:
        log(f"Error: {e}")
        if a.command == "check":
            ping(os.environ.get("HC_PING_URL", "").rstrip("/"), True, f"The check failed: {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
