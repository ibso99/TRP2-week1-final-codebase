import argparse
import json
import math
import shutil
import statistics
from datetime import datetime
from pathlib import Path

from .run import ROOT, SWE_REBENCH_NAMESPACE, read_task_ids

MODES = ("A", "B", "Best")
CHARGE_FIELDS = ("cacheRead", "uncachedInputAndWrites", "output")


def read_jsonl(path):
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def seconds(result):
    return (datetime.fromisoformat(result["finished_at"]) - datetime.fromisoformat(result["started_at"])).total_seconds()


def load_trial(path, mode):
    result = json.loads((path / "result.json").read_text(encoding="utf-8"))
    source = path / "agent" / "copperroute"
    events = read_jsonl(source / "events.jsonl")
    loaded = [event for event in events if event.get("type") == "plugin_loaded" and event["mode"] == mode]
    if len(loaded) != 1:
        raise ValueError(f"Expected one plugin load event in {path}")
    receipts = read_jsonl(source / "receipts.jsonl")
    if len(receipts) != 1:
        raise ValueError(f"Expected one completed receipt in {path}")
    outcomes = (result.get("verifier_result") or {}).get("rewards") or {}
    reward = outcomes.get("reward")
    if result.get("reward_valid") is not True or reward not in (0, 1):
        raise ValueError(f"Missing or invalid binary verifier reward in {path}")
    usage_events = [event for event in events if event["type"] == "usage"]
    if not usage_events:
        raise ValueError(f"No provider attempts recorded in {path}")
    for event in usage_events:
        if (event["usage"] is None or event["usage"]["usd"] is None) and event["stopReason"] not in ("error", "aborted"):
            raise ValueError(f"Missing provider usage or cost for a completed call in {path}")
    rows = read_jsonl(source / "decisions.jsonl") if mode == "Best" else []
    if mode == "Best":
        if not rows or any(row.get("taskOutcome") is None for row in rows):
            raise ValueError(f"Missing completed decisions in {path}")
        if any(row["taskId"] != receipts[0]["taskId"] for row in rows):
            raise ValueError(f"Decision task IDs do not match the receipt in {path}")
    else:
        model = loaded[0]["initialModel"]
        if receipts[0]["modelSwitches"] != 0 or any(
            event["model"] != model for event in usage_events if event["phase"] == "parent"
        ):
            raise ValueError(f"Pinned configuration switched models in {path}")
    lock = json.loads((path / "lock.json").read_text(encoding="utf-8"))
    return {"pass": reward == 1, "wall": seconds(result), "receipt": receipts[0], "events": usage_events,
            "source": source, "loaded": loaded[0], "task_digest": lock["task"]["digest"], "decisions": rows}


def read_billing(path):
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not isinstance(data.get("source"), str) or not data["source"].strip():
        raise ValueError("Billing JSON must identify the source of the paid charges")
    charges = data.get("configurations")
    if not isinstance(charges, dict) or set(charges) != set(MODES):
        raise ValueError("Billing JSON must include exactly A, B, and Best")
    for mode, values in charges.items():
        if not isinstance(values, dict) or set(values) != set(CHARGE_FIELDS):
            raise ValueError(f"Billing for {mode} requires {', '.join(CHARGE_FIELDS)}")
        if any(type(value) not in (int, float) or not math.isfinite(value) or value < 0 for value in values.values()):
            raise ValueError(f"Billing amounts for {mode} must be finite, nonnegative USD")
    return data["source"].strip(), charges


def summarize(trials, charges=None):
    events = [event for trial in trials for event in trial["events"]]
    usage = [event["usage"] for event in events if event["usage"] is not None and event["usage"]["usd"] is not None]
    passes = sum(trial["pass"] for trial in trials)
    cache_reads = sum(row["cacheRead"] for row in usage)
    all_input = cache_reads + sum(row["input"] + row["cacheWrite"] for row in usage)
    costs = {key: sum(row["usd"][key] for row in usage)
             for key in ("uncachedInput", "cacheRead", "cacheWrite", "output")}
    latency = [event["elapsedMs"] for event in events if event["elapsedMs"] is not None]

    def per_pass(cost):
        return f"${cost / passes:.4f}" if passes else "N/A"

    median = f"{statistics.median(latency) / 1000:.2f}s" if latency and len(latency) == len(events) else "N/A"
    wall = statistics.median(trial["wall"] for trial in trials)
    hit_rate = f"{100 * cache_reads / all_input:.1f}%" if all_input else "N/A"
    switches = sum(trial["receipt"]["modelSwitches"] for trial in trials)
    actual = ["Pending verification"] * 5
    if charges is not None:
        paid = sum(charges.values())
        actual = [f"${paid:.4f}", per_pass(paid), *(per_pass(charges[key]) for key in CHARGE_FIELDS)]
    return [f"{passes}/{len(trials)}", *actual, per_pass(sum(costs.values())), per_pass(costs["cacheRead"]),
            per_pass(costs["uncachedInput"] + costs["cacheWrite"]), per_pass(costs["output"]),
            hit_rate, median, f"{wall:.1f}s", str(switches), str(len(events) - len(usage))]


def forecast_summary(trials):
    rows = [row for trial in trials for row in trial["decisions"] if row["phase"] == "parent" and row.get("estimateDelta")]
    if not rows:
        return "No parent decisions with both forecast and usage-priced cost."
    warm = sum(row["decision"]["selected"]["usage"]["cacheRead"] > 0 for row in rows)
    hits = sum(row["actual"]["usage"]["cacheRead"] > 0 for row in rows)
    mean_error = statistics.mean(row["estimateDelta"]["usd"] for row in rows)
    absolute_error = statistics.mean(abs(row["estimateDelta"]["usd"]) for row in rows)
    return (f"Best forecast check on {len(rows)} parent calls. {warm} predicted cache reads and {hits} had reported cache reads. "
            f"Mean usage-priced cost minus forecast was ${mean_error:+.6f} per call. "
            f"Mean absolute error was ${absolute_error:.6f} per call.")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--runs", type=Path, default=ROOT / "runs")
    billing = parser.add_mutually_exclusive_group()
    billing.add_argument("--confirmed-zero-spend", action="store_true",
                        help="Use only after checking the actual charges for these runs on both provider dashboards")
    billing.add_argument("--billing-json", type=Path, help="Audited paid charges by configuration and cost component")
    args = parser.parse_args()
    official = ROOT / "HELDOUT.md"
    if not official.is_file():
        parser.error("Save the official, unchanged task list as HELDOUT.md before reporting held-out results")
    ids = read_task_ids(official)
    billing_source, charges = read_billing(args.billing_json) if args.billing_json else (None, {})
    if args.confirmed_zero_spend:
        billing_source = "Operator reconciliation against provider billing records for these runs"
        charges = {mode: dict.fromkeys(CHARGE_FIELDS, 0) for mode in MODES}
    configurations = {}
    for mode in MODES:
        trials = {}
        for file in sorted((args.runs / mode).glob("*/result.json")):
            detail = json.loads(file.read_text(encoding="utf-8"))
            task = detail["task_name"].removeprefix(SWE_REBENCH_NAMESPACE)
            if task not in ids or task in trials:
                raise ValueError(f"Unexpected or duplicate task {task} in {mode}")
            trials[task] = load_trial(file.parent, mode)
        if set(trials) != set(ids):
            raise ValueError(f"{mode} is missing {', '.join(sorted(set(ids) - set(trials)))}")
        configurations[mode] = trials
    policy_hashes = {trial["loaded"].get("policyHash") for trials in configurations.values() for trial in trials.values()}
    if None in policy_hashes or len(policy_hashes) != 1:
        raise ValueError("Every trial must attest to the same policy hash")
    versions = {trial["loaded"].get("version") for trials in configurations.values() for trial in trials.values()}
    if None in versions or len(versions) != 1:
        raise ValueError("Every trial must use the same Copperroute version")
    engines = {trial["loaded"]["engine"] for trial in configurations["Best"].values()}
    if len(engines) != 1:
        raise ValueError("Every Best trial must use the same engine")
    starts = [{trial["loaded"]["initialModel"] for trial in configurations[mode].values()} for mode in MODES]
    if any(len(models) != 1 for models in starts) or starts[0] != starts[2] or starts[0] == starts[1]:
        raise ValueError("A and Best must start on the same model and B must use the other model")
    for task in ids:
        task_digests = {configurations[mode][task]["task_digest"] for mode in MODES}
        if None in task_digests or len(task_digests) != 1:
            raise ValueError(f"Task artifact differs by configuration for {task}")
    report = [
        "# Held-out SWE-rebench results", "",
        f"Copperroute `{next(iter(versions))}`. Policy SHA-256 `{next(iter(policy_hashes))}`. Best engine `{next(iter(engines))}`.", "",
        "| Configuration | Passed | Paid total | Paid per pass | Paid reads per pass | Paid input + writes per pass | Paid output per pass | Reference per pass | Reference reads per pass | Reference input + writes per pass | Reference output per pass | Cache hit rate | Median LLM call | Median wall time | Parent switches | Calls without priced usage |",
        "|" + "|".join(["---", *["---:"] * 15]) + "|",
    ]
    for mode, trials in configurations.items():
        report.append("| " + " | ".join([mode, *summarize(list(trials.values()), charges.get(mode))]) + " |")
    regressions = [task for task in ids if configurations["A"][task]["pass"] and not configurations["Best"][task]["pass"]]
    report.extend(["", f"Tasks passed by A and failed by Best: {', '.join(regressions) if regressions else 'none'}.",
                   "", forecast_summary(list(configurations["Best"].values())),
                   "", "Per-task verifier outcomes and wall time are in [traces/trials.jsonl](traces/trials.jsonl).", "",
                   "Reference spend uses reported usage and the model catalog's standard token rates on passed and failed tasks. Failed attempts without reported usage are counted separately and excluded from reference spend and cache hit rate. Cache hit rate is read tokens divided by total reported input tokens. Uncached input includes cache writes at their catalog rates."])
    if billing_source:
        report.extend(["", f"Source for paid charges: {billing_source}."])
    traces = ROOT / "traces"
    traces.mkdir(exist_ok=True)
    with (traces / "trials.jsonl").open("w", encoding="utf-8") as stream:
        for mode, trials in configurations.items():
            for task_id, trial in trials.items():
                row = {"mode": mode, "task": task_id, "digest": trial["task_digest"], "pass": trial["pass"],
                       "wallSeconds": trial["wall"], "receipt": trial["receipt"],
                       "artifact": trial["source"].parent.parent.name}
                stream.write(json.dumps(row, separators=(",", ":")) + "\n")
    for task_id, trial in configurations["Best"].items():
        source = trial["source"]
        shutil.copyfile(source / "receipts.jsonl", traces / f"{task_id}.receipt.jsonl")
        for file, suffix in (("decisions.jsonl", "decisions"), ("events.jsonl", "events")):
            rows = read_jsonl(source / file)
            for row in rows:
                row["benchmarkTaskId"] = task_id
                row["benchmarkOutcome"] = "passed" if trial["pass"] else "failed"
            (traces / f"{task_id}.{suffix}.jsonl").write_text(
                "".join(json.dumps(row, separators=(",", ":")) + "\n" for row in rows), encoding="utf-8")
    (ROOT / "RESULTS.md").write_text("\n".join(report) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
