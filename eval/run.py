import argparse
import json
import os
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TASK_ID = re.compile(r"[A-Za-z0-9_.-]+__[A-Za-z0-9_.-]+")
SWE_REBENCH_NAMESPACE = "swe-rebench/"
SWE_REBENCH_DATASET = SWE_REBENCH_NAMESPACE + "swe-rebench-leaderboard"
PROVIDERS = {
    "anthropic": ("ANTHROPIC_API_KEY", "api.anthropic.com"),
    "google": ("GEMINI_API_KEY", "generativelanguage.googleapis.com"),
    "groq": ("GROQ_API_KEY", "api.groq.com"),
    "openai": ("OPENAI_API_KEY", "api.openai.com"),
    "openrouter": ("OPENROUTER_API_KEY", "openrouter.ai"),
}


def read_task_ids(path):
    ids = []
    for line in path.read_text(encoding="utf-8").splitlines():
        text = re.sub(r"^\s*(?:[-*+]\s+|\d+[.)]\s+)?", "", line).strip().strip("`")
        if TASK_ID.fullmatch(text):
            ids.append(text)
        elif not text or text.startswith("#") or text.startswith("<!--"):
            continue
        elif TASK_ID.search(text):
            ids.extend(TASK_ID.findall(text))
        else:
            continue
    if not ids or len(ids) != len(set(ids)):
        raise ValueError(f"{path} must contain a non-empty list of unique SWE-rebench IDs")
    return ids


def harbor_task_filters(ids, dataset):
    if dataset and dataset.partition("@")[0] == SWE_REBENCH_DATASET:
        return [SWE_REBENCH_NAMESPACE + task_id for task_id in ids]
    return ids


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("configuration", choices=["A", "B", "Best"])
    parser.add_argument("ids", type=Path)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--dataset", help="Versioned Harbor dataset reference")
    source.add_argument("--local-dataset", type=Path)
    parser.add_argument("--policy", type=Path, default=ROOT / "policy.json")
    parser.add_argument("--env-file", type=Path, help="Read the selected provider keys from this file")
    parser.add_argument("--engine", choices=["rules", "score"], default="rules")
    parser.add_argument("--tuning", action="store_true")
    parser.add_argument("--print-config", action="store_true")
    parser.add_argument("--concurrent", type=int, default=1)
    args = parser.parse_args()
    policy_path = args.policy.resolve()
    policy = json.loads(policy_path.read_text(encoding="utf-8"))
    ids = read_task_ids(args.ids)
    official = ROOT / "HELDOUT.md"
    if not args.tuning and not args.print_config and args.ids.resolve() != official:
        parser.error("Held-out runs require the official list saved unchanged at HELDOUT.md")
    if args.tuning and official.exists() and set(ids) & set(read_task_ids(official)):
        parser.error("Tuning task list overlaps HELDOUT.md")
    configuration = args.configuration
    model = policy["economy"] if configuration == "B" else policy["baseline"]
    models = [policy["baseline"], policy["economy"]] if configuration == "Best" else [model]
    providers = list(dict.fromkeys(model.split("/", 1)[0] for model in models))
    if unsupported := [provider for provider in providers if provider not in PROVIDERS]:
        parser.error(f"Unknown Pi provider: {', '.join(unsupported)}")
    needed = [PROVIDERS[provider][0] for provider in providers]
    env = dict(os.environ)
    if args.env_file and not args.print_config:
        from dotenv import dotenv_values

        if not args.env_file.is_file():
            parser.error(f"Environment file not found: {args.env_file}")
        values = dotenv_values(args.env_file, interpolate=False)
        env.update({key: values[key] or "" for key in needed if key in values})
    if not args.print_config and (missing := [key for key in needed if not env.get(key)]):
        parser.error(f"Set {' and '.join(missing)} in the host environment")
    if not args.print_config and (output := ROOT / (".tuning" if args.tuning else "runs") / configuration).exists():
        parser.error(f"Run already exists at {output}. Preserve it before starting a fresh run.")
    version = subprocess.check_output(["harbor", "--version"], text=True).strip()
    if version != "0.28.0":
        parser.error(f"Expected Harbor 0.28.0, found {version}")
    command = [
        "harbor", "run", "--agent", "eval.harbor_adapter:CopperroutePi", "--model", model,
        "--skip-model-parsing-and-provider-mapping", "--agent-kwarg", f"copperroute_policy={policy_path}",
        "--env", "docker", "--n-concurrent", str(args.concurrent), "--job-name", configuration,
        "--jobs-dir", str(ROOT / (".tuning" if args.tuning else "runs")),
        "--agent-env", f"COPPERROUTE_MODE={configuration}", "--agent-env", f"COPPERROUTE_ENGINE={args.engine}",
    ]
    command.extend(["--dataset", args.dataset] if args.dataset else ["--path", str(args.local_dataset.resolve())])
    if args.dataset and ("@" not in args.dataset or args.dataset.endswith("@latest")):
        parser.error("Specify the exact dataset version supplied with the task list")
    for task_id in harbor_task_filters(ids, args.dataset):
        command.extend(["--include-task-name", task_id])
    for provider in providers:
        command.extend(["--allow-agent-host", PROVIDERS[provider][1]])
    for key in needed:
        command.extend(["--agent-env", key + "=${" + key + "}"])
    env["PYTHONPATH"] = str(ROOT) + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
    if args.print_config:
        command.append("--print-config")
        for key in needed:
            env[key] = "configuration-check-only"
    subprocess.run(command, cwd=ROOT, env=env, check=True)


if __name__ == "__main__":
    main()
