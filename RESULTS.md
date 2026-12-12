# Held-out SWE-rebench results

The five [official task IDs](HELDOUT.md) are recorded. Official results are pending all 15 trials across A, B, and Best. The local Harbor pilot is documented in [verification/harbor-pilot.json](verification/harbor-pilot.json).

Harbor selected the five official tasks and entered environment setup for Copier in mode A. The Docker Hub connection timed out during base-image lookup or pull, and a later pull reported a DNS lookup failure. The available logs end before a completed held-out verifier result. Preserve the pilot as separate evidence.
