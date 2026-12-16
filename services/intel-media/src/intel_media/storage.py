from __future__ import annotations

import re
from pathlib import Path, PurePosixPath

S3_URI_PREFIX = "s3://botworld-artifacts/"
_WORKSPACE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")


class ArtifactStore:
    """Workspace-namespaced local artifact store mapped to `s3://botworld-artifacts/<ws>/<key>`."""

    def __init__(self, base_dir: str | Path) -> None:
        self.base_dir = Path(base_dir).resolve()
        self.base_dir.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def _validate_workspace_id(workspace_id: str) -> str:
        if not isinstance(workspace_id, str) or not _WORKSPACE_ID_RE.fullmatch(workspace_id):
            raise ValueError(f"Invalid workspace_id for artifact storage: {workspace_id!r}")
        if ".." in workspace_id:
            raise ValueError(f"Traversal disallowed in workspace_id: {workspace_id!r}")
        return workspace_id

    @staticmethod
    def _validate_relative_key(key: str) -> PurePosixPath:
        if not isinstance(key, str) or not key or "\\" in key or key.startswith("/") or key.endswith("/"):
            raise ValueError(f"Invalid artifact key: {key!r}")
        posix_key = PurePosixPath(key)
        if posix_key.is_absolute() or not posix_key.parts:
            raise ValueError(f"Invalid artifact key path: {key!r}")
        for part in posix_key.parts:
            if part in {"", ".", ".."} or "\x00" in part:
                raise ValueError(f"Path traversal disallowed in artifact key: {key!r}")
        return posix_key

    def _target_file_path(self, workspace_id: str, key: str) -> tuple[Path, PurePosixPath]:
        ws = self._validate_workspace_id(workspace_id)
        posix_key = self._validate_relative_key(key)
        ws_root = (self.base_dir / ws).resolve()
        target = (ws_root / Path(*posix_key.parts)).resolve()
        if target == ws_root or not target.is_relative_to(ws_root):
            raise ValueError(f"Artifact path escaped workspace root: {key!r}")
        return target, posix_key

    def put_bytes(
        self,
        workspace_id: str,
        key: str,
        data: bytes,
        content_type: str = "application/octet-stream",
    ) -> str:
        del content_type  # Stored as raw bytes locally; preserved for S3 adapter parity.
        target, posix_key = self._target_file_path(workspace_id, key)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        return f"{S3_URI_PREFIX}{workspace_id}/{posix_key.as_posix()}"

    def parse_uri(self, uri: str, expected_workspace_id: str | None = None) -> tuple[str, str, Path]:
        if not isinstance(uri, str) or not uri.startswith(S3_URI_PREFIX):
            raise ValueError(f"Unsupported artifact URI: {uri!r}")
        remainder = uri[len(S3_URI_PREFIX) :]
        if "/" not in remainder:
            raise ValueError(f"Malformed artifact URI (missing key): {uri!r}")
        workspace_id, rel_key = remainder.split("/", 1)
        if expected_workspace_id is not None and workspace_id != expected_workspace_id:
            raise ValueError(
                f"Cross-workspace artifact access denied ({workspace_id!r} != {expected_workspace_id!r})"
            )
        target, posix_key = self._target_file_path(workspace_id, rel_key)
        return workspace_id, posix_key.as_posix(), target

    def resolve_path(self, uri: str, expected_workspace_id: str | None = None) -> Path:
        _ws, _key, target = self.parse_uri(uri, expected_workspace_id=expected_workspace_id)
        if not target.is_file():
            raise FileNotFoundError(f"Artifact not found: {uri}")
        return target

    def get_bytes(self, uri: str, expected_workspace_id: str | None = None) -> bytes:
        return self.resolve_path(uri, expected_workspace_id=expected_workspace_id).read_bytes()
