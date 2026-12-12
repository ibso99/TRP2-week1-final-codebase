import shlex
from pathlib import Path, PurePosixPath

from harbor.agents.installed.pi import Pi, PiOptions

PI_VERSION = "1.9.0"
REMOTE = PurePosixPath("/tmp/copperroute-extension")
ROOT = Path(__file__).resolve().parents[1]


class CopperrouteOptions(PiOptions):
    copperroute_policy: str | None = None


class CopperroutePi(Pi):
    """Harbor's integrated Pi agent with trial-local instrumentation."""

    options_model = CopperrouteOptions

    def __init__(self, *args, version=None, **kwargs):
        if version not in (None, PI_VERSION):
            raise ValueError(f"Copperroute requires Pi {PI_VERSION}")
        super().__init__(*args, version=PI_VERSION, **kwargs)

    async def install(self, environment):
        await super().install(environment)
        await self.exec_as_agent(environment, f"mkdir -p {REMOTE}/src {REMOTE}/config")
        policy = Path(self.options.copperroute_policy) if self.options.copperroute_policy else ROOT / "policy.json"
        files = {
            "extension.mjs": ROOT / "extension.mjs",
            "policy.json": policy,
            **{f"src/{path.name}": path for path in sorted((ROOT / "src").glob("*.mjs"))},
        }
        for name, path in files.items():
            await self._upload_config_text(
                environment, content=path.read_text(encoding="utf-8"),
                remote_path=(REMOTE / name).as_posix(), filename=path.name,
            )

    def build_cli_flags(self):
        extension = shlex.quote((REMOTE / "extension.mjs").as_posix())
        return f"{super().build_cli_flags()} --no-extensions --no-skills --extension {extension}"

    async def exec_as_agent(self, environment, command, env=None, cwd=None, timeout_sec=None):
        if "pi --print --mode json " in command:
            env = {
                **(env or {}),
                "PI_CODING_AGENT_DIR": (REMOTE / "config").as_posix(),
                "COPPERROUTE_LOG_DIR": (self.environment_logs_dir / "copperroute").as_posix(),
            }
        return await super().exec_as_agent(environment, command, env, cwd, timeout_sec)
