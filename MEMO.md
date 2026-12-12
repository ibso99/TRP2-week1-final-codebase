# To Copperline’s VP of Engineering

Keep Pi pinned to the current model until the held-out evaluation measures what routing saves and which tasks it loses.

Copperroute checks each call against your model allowlist, sensitive path rules and task budget. An engineer can use `/route` to see the selected model, the rule that made the decision and the estimated price of staying or switching. The task receipt shows the model mix, reported usage cost, cache hit rate and an estimate for the same parent calls on the pinned model. `/route-off` returns Pi to that model.

In one local Harbor pilot, all three configurations passed the file verifier. The baseline, economy, and routed configurations used an estimated $0.0220, $0.0019, and $0.0068 in usage priced at catalog rates. The routed run fell between the two fixed baselines. All three logs also exposed an edit-observation error that we fixed and retested in Pi. The pilot supplies a working integration check. Use the shared SWE-rebench comparison to decide whether the accuracy and latency justify routing in production. [Pilot evidence](verification/harbor-pilot.json)
